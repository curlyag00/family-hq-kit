/*
 * server.js - House: upkeep schedule, appliance register, project cost estimates.
 *
 * Two listeners, on purpose:
 *   127.0.0.1:PORT      the full app. Reached only through the Cloudflare
 *                       tunnel (house.family.example, wildcard Access app).
 *   0.0.0.0:FEED_PORT   read-only: GET /api/due and /healthz, nothing else.
 *                       Home Assistant polls this for the daily digest.
 * node.exe has an allow-all inbound firewall rule on this machine, so anything
 * bound to 0.0.0.0 is reachable from the whole LAN. Keeping the writable app on
 * loopback means the LAN can only ever read the due-list.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const { db, migrate, FILES_DIR, DATA_DIR } = require("./db");
const sched = require("./schedule");
const paperwork = require("./paperwork");
const walks = require("./walks");
const partsLib = require("./parts");
const nameplate = require("./nameplate");   // HS2-4: read a nameplate photo into brand / model / serial
const recalls = require("./recalls");
const pets = require("./pets");
const { createWeather } = require("./weather");
const LIFE = require("./lifespan");   // HS2-3

const PORT = Number(process.env.PORT || 7801);
const FEED_PORT = Number(process.env.FEED_PORT || 8805);
const HOST = process.env.HOST || "127.0.0.1";
const MAX_UPLOAD = 25 * 1024 * 1024;

const applied = migrate();
if (applied.length) console.log("migrations applied:", applied.join(", "));

// ---------------------------------------------------------------- helpers

function who(req) {
  // Set by Cloudflare Access on every request through the tunnel.
  const email = req.get("Cf-Access-Authenticated-User-Email");
  return email ? email.split("@")[0] : null;
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;

// Keep only whitelisted fields; "" becomes NULL so cleared inputs clear.
function pick(body, fields) {
  const out = {};
  for (const f of fields) {
    if (!(f in body)) continue;
    let v = body[f];
    if (typeof v === "string") v = v.trim();
    out[f] = v === "" || v === undefined ? null : v;
  }
  return out;
}

function validate(row, { required = [], dates = [], numbers = [] }) {
  for (const f of required) if (row[f] === null || row[f] === undefined) return `${f} is required`;
  for (const f of dates) if (row[f] != null && !ISO.test(row[f])) return `${f} must be YYYY-MM-DD`;
  for (const f of numbers) {
    if (row[f] == null) continue;
    const n = Number(row[f]);
    if (!Number.isFinite(n)) return `${f} must be a number`;
    row[f] = n;
  }
  return null;
}

function insert(table, row) {
  const cols = Object.keys(row);
  const info = db
    .prepare(`INSERT INTO ${table} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`)
    .run(...cols.map((c) => row[c]));
  return info.lastInsertRowid;
}

function update(table, id, row) {
  const cols = Object.keys(row);
  if (!cols.length) return 0;
  return db
    .prepare(`UPDATE ${table} SET ${cols.map((c) => `${c}=?`).join(",")} WHERE id=?`)
    .run(...cols.map((c) => row[c]), id).changes;
}

/*
 * A resource = table + writable fields + validation. Gives POST / PUT / DELETE;
 * the GETs are written by hand below because each one joins differently.
 */
const trashLib = require("./trash");   // HS2-8
const TRASH_DIR = path.join(DATA_DIR, "files-trash");
// Tables whose rows can own files (and lose them when deleted).
const FILE_OWNER = { items: "item", projects: "project", decisions: "decision" };

function crud(app, route, table, fields, rules, after = () => {}) {
  app.post(`/api/${route}`, (req, res) => {
    const row = pick(req.body || {}, fields);
    const err = validate(row, rules);
    if (err) return res.status(400).json({ error: err });
    const id = insert(table, row);
    after(id, req);
    res.status(201).json({ id });
  });
  app.put(`/api/${route}/:id`, (req, res) => {
    const row = pick(req.body || {}, fields);
    const err = validate(row, { ...rules, required: rules.required.filter((f) => f in row) });
    if (err) return res.status(400).json({ error: err });
    if (!update(table, req.params.id, row)) return res.status(404).json({ error: "not found" });
    after(Number(req.params.id), req);
    res.json({ ok: true });
  });
  app.delete(`/api/${route}/:id`, (req, res) => {
    // HS2-8: keep a snapshot (and move the files into files-trash) so Undo / "Recently deleted" can bring it back for 30 days; the delete itself is unchanged.
    let trash = null;
    try { trash = trashLib.snapshot(db, table, Number(req.params.id), { filesDir: FILES_DIR, trashDir: TRASH_DIR, who: who(req) }); } catch (e) { console.error("trash snapshot:", e.message); }
    if (FILE_OWNER[table]) deleteFilesFor(FILE_OWNER[table], req.params.id);
    const n = db.prepare(`DELETE FROM ${table} WHERE id=?`).run(req.params.id).changes;
    if (!n) return res.status(404).json({ error: "not found" });
    res.json({ ok: true, trash });
  });
}

function filesFor(type, id) {
  return db
    .prepare("SELECT id, filename, mime, size, uploaded_at FROM files WHERE owner_type=? AND owner_id=? ORDER BY id")
    .all(type, id);
}

function deleteFilesFor(type, id) {
  for (const f of db.prepare("SELECT * FROM files WHERE owner_type=? AND owner_id=?").all(type, id)) {
    fs.rmSync(path.join(FILES_DIR, f.stored_name), { force: true });
  }
  db.prepare("DELETE FROM files WHERE owner_type=? AND owner_id=?").run(type, id);
}

// ---------------------------------------------------------------- queries

function tasksWithStatus(todayIso = sched.today()) {
  const rows = db
    .prepare(
      `SELECT t.*, i.name AS item_name,
              (SELECT MAX(done_on) FROM completions c WHERE c.task_id = t.id) AS last_done,
              (SELECT COUNT(*) FROM completions c WHERE c.task_id = t.id AND c.kind = 'done') AS times_done
         FROM tasks t LEFT JOIN items i ON i.id = t.item_id
        ORDER BY t.title`
    )
    .all();
  const order = { overdue: 0, soon: 1, unstarted: 2, ok: 3, waiting: 4, snoozed: 5 };
  return rows
    .map((t) => breathing({ ...t, ...sched.taskStatus(t, t.last_done, todayIso), every: sched.everyLabel(t.every_n, t.every_unit) }, todayIso))
    .sort((a, b) =>
      (a.active ? 0 : 1) - (b.active ? 0 : 1) ||
      order[a.status] - order[b.status] ||
      (a.days_left ?? 1e9) - (b.days_left ?? 1e9) ||
      a.title.localeCompare(b.title)
    );
}

// The dryer breathing test (2026-12-12, src/dryer.js): when the dryer's loads run 10+ minutes longer past LG's estimate than in the month
// after its last vent cleaning, "Clean dryer vent duct" is due today (unless it is already overdue, snoozed or switched off). The reason
// rides along as `breathing` (shown on Today and the Upkeep list). Logging the task starts a new baseline month, which clears it.
const dryerLib = require("./dryer");
const dryerFeed = dryerLib.createFeed();
const waterLib = require("./waterheater");
const waterFeed = waterLib.createFeed();
function breathing(t, todayIso) {
  // the water heater's burner (2026-12-13, src/waterheater.js): Smart Home says when the flush / burner tasks are due now
  const why = t.active ? waterLib.reason(waterFeed.get(), t.title) : null;
  if (why) return t.status === "overdue" || t.status === "snoozed" ? t : { ...t, breathing: why, next_due: todayIso, days_left: 0, status: "soon" };
  if (!t.active || String(t.title).trim().toLowerCase() !== dryerLib.TASK_TITLE.toLowerCase()) return t;
  const cleaned = db.prepare("SELECT MAX(done_on) FROM completions WHERE task_id = ? AND kind != 'skipped'").pluck().get(t.id);
  const d = dryerLib.drift(dryerFeed.get(), cleaned || null, todayIso);
  if (!d.due || t.status === "overdue" || t.status === "snoozed") return { ...t, dryer_test: d };
  return { ...t, dryer_test: d, breathing: dryerLib.sentence(d), next_due: todayIso, days_left: 0, status: "soon" };
}

function warranties(todayIso = sched.today()) {
  // Active items whose warranty ends within 90 days, or ended in the last 30.
  return db
    .prepare(
      `SELECT id, name, brand, model, warranty_until FROM items
        WHERE retired_on IS NULL AND warranty_until IS NOT NULL
          AND warranty_until BETWEEN ? AND ?
        ORDER BY warranty_until`
    )
    .all(sched.addDays(todayIso, -30), sched.addDays(todayIso, 90))
    .map((w) => ({ ...w, days_left: sched.daysBetween(todayIso, w.warranty_until) }));
}

// A project's cost is its low-high ESTIMATE (the user's backlog, used to prioritise
// the work). The midpoint is what totals and "cheapest first" sort by.
const estMid = (p) => {
  const lo = p.cost_low ?? p.cost_high ?? 0;
  const hi = p.cost_high ?? lo;
  return (lo + hi) / 2;
};

function projectsList() {
  return db
    .prepare(
      `SELECT p.*,
         (SELECT COUNT(*) FROM project_todos d WHERE d.project_id=p.id AND d.done_on IS NULL) AS open_todos
       FROM projects p
       ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'planning' THEN 1 WHEN 'shelved' THEN 2 ELSE 3 END, p.name`
    )
    .all()
    .map((p) => ({ ...p, cost_mid: estMid(p) }));
}

function dueFeed() {
  const todayIso = sched.today();
  const active = tasksWithStatus(todayIso).filter((t) => t.active);
  const overdue = active.filter((t) => t.status === "overdue");
  const soon = active.filter((t) => t.status === "soon");
  const unstarted = active.filter((t) => t.status === "unstarted");
  const w = warranties(todayIso);
  return {
    // HA: the sensor state. "attention" only for things that are actually late.
    state: overdue.length ? "attention" : "ok",
    today: todayIso,
    overdue: overdue.length,
    due_soon: soon.length,
    unstarted: unstarted.length,
    warranties_expiring: w.filter((x) => x.days_left >= 0).length,
    overdue_tasks: overdue.map((t) => `${t.title} (${-t.days_left}d late)`),
    due_soon_tasks: soon.map((t) => `${t.title} (${t.days_left === 0 ? "today" : `in ${t.days_left}d`})`),
    warranty_items: w.filter((x) => x.days_left >= 0).map((x) => `${x.name} (${x.warranty_until})`),
  };
}

// ---------------------------------------------------------------- app

// HS-5: NWS freeze / heavy-rain suggestions. Coordinates = the house (access\home.json); env HOUSE_LAT / HOUSE_LON override. Tests replace app.locals.weather.
const HOME = require("../../access/home").get();   // INT-5: the one place that says where the house is (access\home.json)
const weather = createWeather({ lat: Number(process.env.HOUSE_LAT) || HOME.lat, lon: Number(process.env.HOUSE_LON) || HOME.lng });

const storms = require("./storms");   // HS2-7: severe-storm warnings at the house become a Today suggestion
const stormFeed = storms.createStormFeed({ point: { lat: Number(process.env.HOUSE_LAT) || HOME.lat, lng: Number(process.env.HOUSE_LON) || HOME.lng } });

const airq = require("./airquality");   // HS2-12: poor outdoor air becomes a Today suggestion to check the HVAC filter
const airFeed = airq.createFeed({ lat: Number(process.env.HOUSE_LAT) || HOME.lat, lng: Number(process.env.HOUSE_LON) || HOME.lng });

const app = express();
// CR.1 step 3 (2026-12-14): the signed viewer in report mode (access/viewer.js; counts in data/viewer-report.json, Tech row "Signed viewer").
app.use(require("../../access/viewer").forApp("house", require("./db").DATA_DIR));
app.use((req, res, next) => { if (req.body === undefined) req.body = {}; next(); });   // Express 5 leaves req.body undefined when nothing is parsed; 4 gave {}
app.locals.weather = weather;
app.locals.airq = airFeed;
app.locals.storms = stormFeed;
app.disable("x-powered-by");
app.use(express.json({ limit: "1mb" }));
// The service worker is generated (family-core/sw.js): the cache name is a hash of public\, so a changed file always refreshes clients.
// Mounted before the static files. The old house-v7 cache is deleted by the worker's activate step. Never keeps /api/ answers (the old worker also skipped /api/files/).
app.get("/sw.js", require("../../family-core/sw").handler({ publicDir: path.join(__dirname, "..", "public"), name: "house",
  shell: ["./", "index.html", "styles.css", "app.js", "lifecycle.js", "v3.js", "icon.svg", "manifest.webmanifest", "_shared/family.css", "_shared/nav.js", "_shared/upload.js", "_shared/photos.js"] }));
// Family design system at _shared/ (mounted FIRST) and public\ only, no-cache: family-core/static.js; SHARED_DIR overrides the shared folder (tests set it). No gate sits between them.
require("../../family-core/static").mount(app, express, { root: path.join(__dirname, "..") });

app.get("/healthz", (req, res) => res.json({ ok: true }));
// The tools the household assistant (C:\Apps\Assistant) may use here: a static manifest, reads only for now.
// Hub search (Hub/src/search.js): one short line per hit. The hub only asks for viewers who may see this app.
app.get("/api/search", (req, res) => {
  const q = String(req.query.q || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 60);
  if (q.length < 2) return res.json({ results: [] });
  const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
  const find = (cols, sql) => db.prepare(sql.replace("{W}", "(" + cols.map((c) => `${c} LIKE @q ESCAPE '\\'`).join(" OR ") + ")")).all({ q: like });
  const out = [];
  for (const r of find(["name", "brand", "model", "serial", "room", "vendor", "notes"], "SELECT id, name, brand, model, room, retired_on FROM items WHERE {W} ORDER BY retired_on IS NOT NULL, name LIMIT 6"))
    out.push({ kind: "Thing", title: r.name, detail: [r.room, [r.brand, r.model].filter(Boolean).join(" "), r.retired_on ? "retired" : null].filter(Boolean).join(" · "), link: `#things/${r.id}` });
  for (const r of find(["title", "how_to"], "SELECT id, title FROM tasks WHERE {W} ORDER BY title LIMIT 4")) out.push({ kind: "Upkeep", title: r.title, link: "#upkeep" });
  for (const r of find(["name", "breed", "vet", "notes"], "SELECT id, name, species, breed FROM pets WHERE {W} ORDER BY name LIMIT 4")) out.push({ kind: "Pet", title: r.name, detail: [r.species, r.breed].filter(Boolean).join(" · "), link: `#pets/${r.id}` });
  for (const r of find(["name", "notes"], "SELECT id, name, status FROM projects WHERE {W} ORDER BY name LIMIT 4")) out.push({ kind: "Project", title: r.name, detail: r.status, link: `#projects/${r.id}` });
  for (const r of find(["title", "problem", "constraints", "why"], "SELECT id, title, status FROM decisions WHERE {W} ORDER BY status = 'open' DESC, id DESC LIMIT 4")) out.push({ kind: "Decision", title: r.title, detail: r.status, link: `#decisions/${r.id}` });
  res.json({ results: out.slice(0, 12) });
});

app.get("/api/agent", (req, res) => res.sendFile(path.join(__dirname, "..", "agent.json")));
// What changed since a date: the household assistant's whats_new tool reads this (roadmap B.1 phase 5). Newest first, at most 40.
app.get("/api/changes", (req, res) => {
  const since = String(req.query.since || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) return res.status(400).json({ error: "since must be YYYY-MM-DD" });
  const iso = (s) => (String(s).length === 10 ? `${s}T00:00` : String(s).replace(" ", "T").slice(0, 16));
  const out = [];
  for (const r of db.prepare("SELECT c.done_on, c.done_by, t.title FROM completions c JOIN tasks t ON t.id = c.task_id WHERE c.done_on >= ? AND c.kind = 'done'").all(since))
    out.push({ at: iso(r.done_on), what: `Done: ${r.title}`, who: r.done_by || null });
  for (const r of db.prepare("SELECT d.title, d.decided_on, o.name AS pick FROM decisions d LEFT JOIN decision_options o ON o.id = d.picked_option_id WHERE d.status = 'decided' AND d.decided_on >= ?").all(since))
    out.push({ at: iso(r.decided_on), what: `Decided: ${r.title}${r.pick ? ` (${r.pick})` : ""}`, who: null });
  for (const r of db.prepare("SELECT m.decided_at, m.decided_by, i.name, r.title FROM recall_matches m JOIN items i ON i.id = m.item_id JOIN recalls r ON r.id = m.recall_id WHERE m.state = 'mine' AND m.decided_at >= ?").all(since))
    out.push({ at: iso(r.decided_at), what: `Recall applies to ${r.name}: ${r.title}`, who: r.decided_by || null });
  for (const r of db.prepare("SELECT l.done_on, l.done_by, l.title, p.name FROM pet_log l JOIN pets p ON p.id = l.pet_id WHERE l.done_on >= ?").all(since))
    out.push({ at: iso(r.done_on), what: `${r.name}: ${r.title}`, who: r.done_by || null });
  out.sort((a, b) => b.at.localeCompare(a.at));
  res.json({ since, changes: out.slice(0, 40) });
});
app.get("/api/due", (req, res) => res.json(dueFeed()));

// deals: may this viewer open the Deals app (Alex only, Hub/src/access.js)? Decides whether "Watch in Deals" shows.
// Deals (Alex) and the adult look-ups (Alex + Sam): C:\Apps\access\people.json (2026-10-28; was DEALS_EMAILS and ADULT_EMAILS)
const PEOPLE = require(process.env.PEOPLE_MODULE || path.join(__dirname, "..", "..", "access", "people"));
app.get("/api/me", (req, res) => res.json({ user: who(req), name: (PEOPLE.find(req.get("Cf-Access-Authenticated-User-Email")) || {}).name || null, people: PEOPLE.people().map((p) => p.name), deals: !!(PEOPLE.find(req.get("Cf-Access-Authenticated-User-Email")) || {}).private, adult: !!(PEOPLE.find(req.get("Cf-Access-Authenticated-User-Email")) || {}).adult }));

// The hub's Today page (C:\Apps\Hub, /_hub/today): upkeep due in the next week, with the
// call that checks each one off and the one that undoes it. Paths are relative to this app.
app.get("/api/today", (req, res) => {
  const days = Math.max(7, Math.min(62, Number(req.query.days) || 7));   // the hub Agenda asks further ahead (HB-6); Today asks for the default 7
  const todayIso = sched.today();
  const me = (PEOPLE.find(req.get("Cf-Access-Authenticated-User-Email")) || {}).name || null;
  const items = tasksWithStatus(todayIso)
    .filter((t) => t.active && (t.status === "overdue" || (t.status === "soon" && t.days_left <= days)))
    .sort((a, b) => (b.assignee === me && me ? 1 : 0) - (a.assignee === me && me ? 1 : 0))   // HS-4: your own tasks first (stable sort keeps the due order inside each group)
    .map((t) => ({
      id: `task-${t.id}`,
      title: t.title,
      detail: t.breathing || [t.item_name ? `${t.item_name} · ${t.every}` : t.every, t.assignee ? (t.assignee === me ? "yours" : `for ${t.assignee}`) : null, t.season ? `season ${t.season}` : null].filter(Boolean).join(" · "),
      due: t.next_due,
      tone: t.status === "overdue" ? "bad" : t.breathing ? "warn" : "",
      link: `#done/${t.id}`,   // HS2-6: tapping the row opens the Done form (date, cost, notes); the Done button still logs it with one tap
      actions: [{ label: "Done", method: "POST", path: `api/tasks/${t.id}/done`, body: {}, undo: { method: "DELETE", path: "api/completions/{id}" } }],
    }));
  // HS-2: a warranty ending within 90 days (or ended earlier this calendar month) is on Today, one item each, warn inside 30 days. Items with no end date never appear.
  for (const w of warranties(todayIso).filter((x) => (x.days_left >= 0 && x.days_left <= Math.max(days, 90)) || (x.days_left < 0 && x.warranty_until.slice(0, 7) === todayIso.slice(0, 7)))) {
    const left = w.days_left < 0 ? `ended ${-w.days_left} day${w.days_left === -1 ? "" : "s"} ago` : w.days_left === 0 ? "ends today" : `ends in ${w.days_left} days`;
    items.push({ id: `warranty-${w.id}`, title: `${w.name}: warranty ${w.days_left < 0 ? "ended" : "ends"}`, detail: [[w.brand, w.model].filter(Boolean).join(" "), left].filter(Boolean).join(" · "), due: w.warranty_until, tone: w.days_left <= 30 ? "warn" : "", link: `#things/${w.id}` });
  }
  // Warranty walks (2026-12-11, src/walks.js): 60 days before a warranty ends, one task per week of end dates, with its checklist page.
  for (const w of walks.list(db, todayIso).filter((x) => !x.done_on && x.items.length)) {
    const first = w.items[0];
    items.push({ id: `walk-${w.id}`, title: w.title, detail: `Try every feature while repairs are free · ${first.days_left === 0 ? "a warranty ends today" : `first warranty ends in ${first.days_left} days`}`,
      due: w.due_on, tone: first.days_left <= 14 ? "warn" : "", link: `#walk/${w.id}`,
      actions: [{ label: "Done", method: "POST", path: `api/walks/${w.id}/done`, body: {}, undo: { method: "POST", path: `api/walks/${w.id}/undo`, body: {} } }] });
  }
  // House alone, step 2: the meter's questions, for Alex and Sam only. "No" is one tap here (and undoes); "Yes" needs the trip, so it opens the Experiments page.
  if ((PEOPLE.find(req.get("Cf-Access-Authenticated-User-Email") || "") || {}).adult) {
    const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const fd = (iso) => `${MON[+iso.slice(5, 7) - 1]} ${+iso.slice(8)}`;
    for (const a of experiments.pendingAsks()) {
      const range = `${fd(a.from_on)}-${a.from_on.slice(5, 7) === a.to_on.slice(5, 7) ? +a.to_on.slice(8) : fd(a.to_on)}, ${a.from_on.slice(0, 4)}`;
      items.push({ id: `away-${a.id}`, title: `The meter says nobody was home ${range}. Was this a trip?`,
        detail: `${a.days} days at about ${Math.round(a.avg_kwh)} kWh a day, against ${Math.round(a.normal_kwh)} on normal days with that weather`, due: todayIso, tone: "", link: "#experiments",
        actions: [{ label: "No", method: "POST", path: `api/away/${a.id}/no`, body: {}, undo: { method: "POST", path: `api/away/${a.id}/undo`, body: {} } }] });
    }
  }
  // Paperwork the finder turned up: Add fills in the blanks on the item, Dismiss hides it; both undo.
  for (const f of paperwork.pending(db).slice(0, 5)) {
    const set = Object.keys(f.will_set);
    if (!set.length) continue;
    items.push({
      id: `find-${f.id}`, title: `Paperwork found for ${f.name}`, detail: `${f.summary}${f.warranty_months ? " (the maker's usual term: check your receipt)" : ""}`, due: todayIso, tone: "", link: `#things/${f.item_id}`,
      actions: [
        { label: "Add", method: "POST", path: `api/finds/${f.id}/apply`, body: {}, undo: { method: "POST", path: `api/finds/${f.id}/undo`, body: {} } },
        { label: "Dismiss", method: "POST", path: `api/finds/${f.id}/dismiss`, body: {}, undo: { method: "POST", path: `api/finds/${f.id}/restore`, body: {} } },
      ],
    });
  }
  // Possible recalls: someone says whether it is ours. Both answers undo back to undecided.
  for (const m of recalls.pending(db).slice(0, 5)) {
    const undo = { method: "POST", path: `api/recall-matches/${m.id}/undo`, body: {} };
    items.push({
      id: `recall-${m.id}`, title: `Possible recall: ${m.item_name}`, detail: `${m.title} · ${m.reason}`, due: todayIso, tone: "warn", link: `#things/${m.item_id}`,
      actions: [
        { label: "It's ours", method: "POST", path: `api/recall-matches/${m.id}/mine`, body: {}, undo },
        { label: "Not ours", method: "POST", path: `api/recall-matches/${m.id}/not-mine`, body: {}, undo },
      ],
    });
  }
  // Pet reminders: overdue or due in the next two weeks. Done moves the date on; the undo deletes the log row, which puts it back.
  for (const r of pets.dueSoon(db, todayIso)) {
    items.push({
      id: `pet-${r.id}`, title: `${r.pet_name}: ${r.title}`, detail: r.days_left < 0 ? `${-r.days_left} days late` : r.days_left === 0 ? "Due today" : `Due in ${r.days_left} days`,
      due: r.due_on, tone: r.days_left < 0 ? "bad" : "", link: `#pets/${r.pet_id}`,
      actions: [{ label: "Done", method: "POST", path: `api/pet-reminders/${r.id}/done`, body: {}, undo: { method: "DELETE", path: "api/pet-log/{id}" } }],
    });
  }
  // HS-5: weather SUGGESTIONS (never a change to a due date). Heavy rain: only when an outdoor-flagged task is due in the next 3 days, naming it.
  // No buttons: it leaves on its own when the forecast does. The freeze tip was removed 2026-12-12 (Alex: the hose bibs survived a week below freezing).
  const wx = app.locals.weather && app.locals.weather.current();
  if (wx && wx.rain) {
    const outdoor = tasksWithStatus(todayIso).filter((t) => t.active && t.outdoor && (t.status === "overdue" || (t.status === "soon" && t.days_left <= 3)));
    if (outdoor.length) items.push({ id: `wx-rain-${wx.rain.at.slice(0, 10)}`, title: "Heavy rain forecast: maybe hold the outdoor jobs", detail: `${wx.rain.text}${wx.rain.pop != null ? `, ${wx.rain.pop}% chance` : ""}. Due soon: ${outdoor.slice(0, 3).map((t) => t.title).join(", ")}.`, due: wx.rain.at.slice(0, 10), tone: "", link: "#upkeep" });
  }
  try { items.push(...storms.toItems(app.locals.storms.get(), todayIso)); } catch (e) { console.error("storms:", e.message); }   // HS2-7
  try { items.push(...airq.toItems(app.locals.airq.get(), todayIso)); } catch (e) { console.error("air quality:", e.message); }   // HS2-12
  res.json({ today: todayIso, items });
});

// "Your 2026" on Family HQ (2026-12-10, Hub/src/year.js): { cards, family }. Upkeep jobs the viewer logged as done (done_by = the part of
// their Access email before the @, as who() writes it) and the job they did most; family = every job logged done. NO costs (never money).
app.get("/api/year", (req, res) => {
  res.set("Cache-Control", "no-store");
  const me = who(req);
  if (!me || !PEOPLE.find(req.get("Cf-Access-Authenticated-User-Email"))) return res.status(401).json({ error: "Sign in first." });
  const y = Number(req.query.y || String(new Date().getFullYear()));
  if (!Number.isInteger(y) || y < 2000 || y > 2100) return res.status(400).json({ error: "y must look like 2026" });
  const rows = db.prepare("SELECT c.done_by, t.title FROM completions c JOIN tasks t ON t.id = c.task_id WHERE c.kind = 'done' AND c.done_on LIKE ?").all(`${y}%`);
  const mine = rows.filter((r) => String(r.done_by || "").toLowerCase() === me.toLowerCase());
  const cards = [];
  if (mine.length) {
    cards.push({ big: String(mine.length), small: `house job${mine.length === 1 ? "" : "s"} you logged done` });
    const fav = Object.entries(mine.reduce((m, r) => ((m[r.title] = (m[r.title] || 0) + 1), m), {})).sort((a, b) => b[1] - a[1])[0];
    if (fav && fav[1] > 1) cards.push({ big: fav[0], small: `the job you did most: ${fav[1]} times` });
  }
  res.json({ year: y, cards, family: rows.length ? [{ big: String(rows.length), small: "house upkeep jobs done" }] : [] });
});

app.get("/api/summary", (req, res) => {
  const todayIso = sched.today();
  res.json({
    today: todayIso,
    tasks: tasksWithStatus(todayIso).filter((t) => t.active),
    warranties: warranties(todayIso),
    walks: walks.list(db, todayIso).filter((w) => !w.done_on && w.items.length).map((w) => ({ id: w.id, title: w.title, due_on: w.due_on, first_end: w.items[0].warranty_until, count: w.items.length })),
    // Projects on Today: only what's in progress; the full ranked backlog is the Projects tab.
    projects: projectsList().filter((p) => p.status === "active"),
    backlog: (() => {
      const open = projectsList().filter((p) => p.status === "planning" || p.status === "active");
      return {
        open: open.length,
        est_total: open.reduce((s, p) => s + p.cost_mid, 0),
        est_low: open.reduce((s, p) => s + (p.cost_low ?? p.cost_high ?? 0), 0),
        est_high: open.reduce((s, p) => s + (p.cost_high ?? p.cost_low ?? 0), 0),
      };
    })(),
    recent: db
      .prepare(
        `SELECT c.*, t.title FROM completions c JOIN tasks t ON t.id=c.task_id
          ORDER BY c.done_on DESC, c.id DESC LIMIT 8`
      )
      .all(),
  });
});

// --- tasks
app.get("/api/tasks", (req, res) => res.json(tasksWithStatus()));
app.get("/api/tasks/:id/history", (req, res) => {
  const rows = db.prepare("SELECT * FROM completions WHERE task_id=? ORDER BY done_on DESC, id DESC").all(req.params.id);
  const pics = db.prepare("SELECT p.id, p.completion_id, p.filename, p.mime, p.size FROM completion_photos p JOIN completions c ON c.id = p.completion_id WHERE c.task_id = ? ORDER BY p.id").all(req.params.id);
  res.json(rows.map((c) => ({ ...c, photos: pics.filter((p) => p.completion_id === c.id) })));   // BB-2
});

// BB-2 Photos everywhere (2026-12-03): photos on "Done with details" (one task completion), through family-core/uploads.js: photos only,
// 8 MB, 10 per entry, random names in data/task-photos/, inline + nosniff. Anyone in the household (House is open to the whole family);
// the extended family and a request with no Access email get 403.
const uploads = require("../../family-core/uploads");
const TASK_PHOTOS = uploads.make({ express, db, dir: path.join(DATA_DIR, "task-photos"), table: "completion_photos", parentCol: "completion_id", types: uploads.IMAGES, maxPerParent: 10, noun: "photos" });
TASK_PHOTOS.mount(app, { route: "/api/completion-photos", parentExists: (id) => db.prepare("SELECT 1 FROM completions WHERE id=?").get(id), guard: uploads.viewerGuard(PEOPLE) });
// After a "Recently deleted" purge: photo files whose completion is gone and no longer held by any snapshot.
const sweepTaskPhotos = () => TASK_PHOTOS.sweep({ keep: uploads.namesInTrash(db) });
// HS-3 season (both months or neither), HS-4 assignee (a name in people.json or empty), HS-5 outdoor flag.
const taskRules = (req, res, next) => {
  const b = req.body || {};
  if ("season_from" in b || "season_to" in b) {
    const f = b.season_from === "" ? null : b.season_from, t = b.season_to === "" ? null : b.season_to;
    const ok = (v) => Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 12;
    if ((f == null) !== (t == null)) return res.status(400).json({ error: "Pick both months of the season, or neither." });
    if (f != null && !(ok(f) && ok(t))) return res.status(400).json({ error: "Season months are 1 to 12." });
  }
  if ("assignee" in b && b.assignee !== "" && b.assignee != null && !PEOPLE.people().some((p) => p.name === b.assignee)) return res.status(400).json({ error: "Assign it to someone in the family list, or leave it empty." });
  if ("outdoor" in b && ![0, 1, "0", "1", true, false].includes(b.outdoor)) return res.status(400).json({ error: "outdoor is 0 or 1" });
  next();
};
app.post("/api/tasks", taskRules);
app.put("/api/tasks/:id", taskRules);
crud(app, "tasks", "tasks", ["title", "item_id", "every_n", "every_unit", "how_to", "active", "snooze_until", "season_from", "season_to", "assignee", "outdoor"], {
  required: ["title", "every_n", "every_unit"],
  dates: ["snooze_until"],
  numbers: ["item_id", "every_n", "active", "season_from", "season_to", "outdoor"],
});

// HS-4: what upkeep has cost, per year and per thing (from the cost typed when a task was logged; skipped / estimated entries carry none).
app.get("/api/costs", (req, res) => {
  // Upkeep logged on tasks plus one-off repairs and service on things (HS2-2).
  const rows = db.prepare(`SELECT year, item_id, name, SUM(n) AS n, ROUND(SUM(total), 2) AS total FROM (
      SELECT substr(c.done_on, 1, 4) AS year, t.item_id, COALESCE(i.name, 'General upkeep') AS name, COUNT(*) AS n, SUM(c.cost) AS total
        FROM completions c JOIN tasks t ON t.id = c.task_id LEFT JOIN items i ON i.id = t.item_id
       WHERE c.cost IS NOT NULL AND c.cost > 0 AND c.kind = 'done' GROUP BY year, t.item_id
      UNION ALL
      SELECT substr(e.happened_on, 1, 4), e.item_id, i.name, COUNT(*), SUM(e.cost)
        FROM item_events e JOIN items i ON i.id = e.item_id WHERE e.cost IS NOT NULL AND e.cost > 0 GROUP BY 1, e.item_id
    ) GROUP BY year, item_id ORDER BY year DESC, total DESC`).all();
  const years = [];
  for (const r of rows) {
    let y = years.find((x) => x.year === r.year);
    if (!y) years.push((y = { year: r.year, total: 0, items: [] }));
    y.total = Math.round((y.total + r.total) * 100) / 100;
    y.items.push({ item_id: r.item_id, name: r.name, n: r.n, total: r.total });
  }
  res.json({ years });
});

app.post("/api/tasks/:id/done", (req, res) => {
  const task = db.prepare("SELECT id FROM tasks WHERE id=?").get(req.params.id);
  if (!task) return res.status(404).json({ error: "not found" });
  const row = pick(req.body || {}, ["done_on", "cost", "notes"]);
  row.done_on = row.done_on || sched.today();
  const err = validate(row, { required: [], dates: ["done_on"], numbers: ["cost"] });
  if (err) return res.status(400).json({ error: err });
  if (row.done_on > sched.today()) return res.status(400).json({ error: "done_on is in the future" });
  const id = insert("completions", { task_id: task.id, done_by: who(req), ...row });
  db.prepare("UPDATE tasks SET snooze_until=NULL WHERE id=?").run(task.id);
  res.status(201).json({ id });
});
// HS-1: move a task's clock WITHOUT pretending the work was done (kind 'skipped'), or start the clock of a never-logged task from an estimate (kind 'estimate').
// Neither counts as a completion in "times done" or "what changed"; both show in the history with their label and can be removed like any entry.
app.post("/api/tasks/:id/skip", (req, res) => {
  const task = db.prepare("SELECT id, title FROM tasks WHERE id=?").get(req.params.id);
  if (!task) return res.status(404).json({ error: "not found" });
  const id = insert("completions", { task_id: task.id, done_on: sched.today(), done_by: who(req), kind: "skipped", notes: "Skipped this time" });
  db.prepare("UPDATE tasks SET snooze_until=NULL WHERE id=?").run(task.id);
  res.status(201).json({ id });
});
app.post("/api/tasks/:id/start-clock", (req, res) => {
  const task = db.prepare("SELECT id FROM tasks WHERE id=?").get(req.params.id);
  if (!task) return res.status(404).json({ error: "not found" });
  if (db.prepare("SELECT 1 FROM completions WHERE task_id=?").get(task.id)) return res.status(409).json({ error: "That task already has history." });
  const ago = Number((req.body || {}).days_ago);
  if (!Number.isInteger(ago) || ago < 0 || ago > 3650) return res.status(400).json({ error: "days_ago is 0 to 3650." });
  const id = insert("completions", { task_id: task.id, done_on: sched.addDays(sched.today(), -ago), done_by: who(req), kind: "estimate", notes: ago === 0 ? "Clock started today (last time not known)" : `Estimated when the clock was started (about ${ago} days ago)` });
  res.status(201).json({ id });
});
app.delete("/api/completions/:id", (req, res) => {
  TASK_PHOTOS.removeFor(Number(req.params.id));   // BB-2: its photos leave the disk (the rows go with the completion)
  const n = db.prepare("DELETE FROM completions WHERE id=?").run(req.params.id).changes;
  res.status(n ? 200 : 404).json(n ? { ok: true } : { error: "not found" });
});

// --- pets (2026-10-30)
const petRules = (req, res, next) => {
  const b = req.body || {};
  if (b.kind != null && b.kind !== "" && !pets.KINDS.includes(b.kind)) return res.status(400).json({ error: `kind must be one of ${pets.KINDS.join(", ")}` });
  if (b.pet_id != null && !db.prepare("SELECT 1 FROM pets WHERE id=?").get(b.pet_id)) return res.status(400).json({ error: "no such pet" });
  if (b.every_months != null && b.every_months !== "" && !(Number.isInteger(Number(b.every_months)) && Number(b.every_months) >= 1 && Number(b.every_months) <= 120)) return res.status(400).json({ error: "every_months must be 1 to 120" });
  next();
};
app.get("/api/pets", (req, res) => res.json(pets.overview(db)));
app.use("/api/pet-reminders", petRules);
crud(app, "pets", "pets", ["name", "species", "breed", "birthday", "weight_lb", "vet", "vet_phone", "notes", "passed_on"], { required: ["name"], dates: ["birthday", "passed_on"], numbers: ["weight_lb"] });
crud(app, "pet-reminders", "pet_reminders", ["pet_id", "title", "kind", "due_on", "every_months", "cost", "notes"], { required: ["pet_id", "title"], dates: ["due_on"], numbers: ["pet_id", "every_months", "cost"] });
app.post("/api/pet-reminders/:id/done", (req, res) => reply(res, pets.done(db, Number(req.params.id), { ...pick(req.body || {}, ["date", "cost", "notes"]), by: who(req) })));
app.post("/api/pets/:id/log", (req, res) => reply(res, pets.logVisit(db, Number(req.params.id), req.body || {}, who(req))));
app.delete("/api/pet-log/:id", (req, res) => reply(res, pets.undoLog(db, Number(req.params.id))));

// --- items
app.get("/api/items", (req, res) => {
  const items = db.prepare("SELECT * FROM items ORDER BY retired_on IS NOT NULL, category, name").all();
  const files = db.prepare("SELECT owner_id, COUNT(*) n FROM files WHERE owner_type='item' GROUP BY owner_id").all();
  const counts = Object.fromEntries(files.map((f) => [f.owner_id, f.n]));
  res.json(items.map((i) => ({ ...i, file_count: counts[i.id] || 0 })));
});
app.get("/api/items/:id", (req, res) => {
  const item = db.prepare("SELECT * FROM items WHERE id=?").get(req.params.id);
  if (!item) return res.status(404).json({ error: "not found" });
  res.json({
    ...item,
    files: filesFor("item", item.id),
    tasks: tasksWithStatus().filter((t) => t.item_id === item.id),
    recalls: recalls.forItem(db, item.id),
    parts: partsLib.forItem(db, item.id),
    // HS2-2: one-off repairs and service; "repairs so far" against what replacing it would cost. HS2-3: expected life.
    events: db.prepare("SELECT * FROM item_events WHERE item_id=? ORDER BY happened_on DESC, id DESC").all(item.id),
    repairs_total: db.prepare("SELECT ROUND(COALESCE(SUM(cost), 0), 2) FROM item_events WHERE item_id=?").pluck().get(item.id),
    life: LIFE.of(item, sched.today()),
    checklist: walks.stepsFor(item),
  });
});
// The thing's "test every feature" checklist (2026-12-11): anyone in the family list may edit it; once saved, the night look-up never replaces it.
app.put("/api/items/:id/checklist", (req, res) => {
  if (!PEOPLE.find(req.get("Cf-Access-Authenticated-User-Email"))) return res.status(401).json({ error: "Sign in first." });
  const item = db.prepare("SELECT id FROM items WHERE id=?").get(req.params.id);
  if (!item) return res.status(404).json({ error: "not found" });
  const text = walks.cleanChecklist(req.body && req.body.checklist);
  db.prepare("UPDATE items SET feature_checklist = ?, checklist_edited = 1 WHERE id = ?").run(text, item.id);
  res.json({ ok: true, checklist: walks.stepsFor(db.prepare("SELECT * FROM items WHERE id=?").get(item.id)) });
});

// Warranty walks (2026-12-11, src/walks.js).
app.get("/api/walks", (req, res) => res.json(walks.list(db)));
app.get("/api/walks/:id", (req, res) => {
  const w = walks.list(db).find((x) => x.id === Number(req.params.id));
  if (!w) return res.status(404).json({ error: "That walk is not here any more." });
  res.json(w);
});
app.post("/api/walks/:id/done", (req, res) => {
  const on = req.body && req.body.done_on;
  if (on != null && (!/^\d{4}-\d{2}-\d{2}$/.test(on) || on > sched.today())) return res.status(400).json({ error: "done_on must be a date, not in the future" });
  reply(res, walks.done(db, Number(req.params.id), who(req), on || sched.today()));
});
app.post("/api/walks/:id/undo", (req, res) => reply(res, walks.undone(db, Number(req.params.id))));
const EVENT_KINDS = ["repair", "service", "part", "other"];
app.post("/api/items/:id/events", (req, res) => {
  const item = db.prepare("SELECT id FROM items WHERE id=?").get(req.params.id);
  if (!item) return res.status(404).json({ error: "not found" });
  const row = pick(req.body || {}, ["kind", "happened_on", "cost", "vendor", "notes"]);
  row.happened_on = row.happened_on || sched.today();
  row.kind = row.kind || "repair";
  const err = validate(row, { required: [], dates: ["happened_on"], numbers: ["cost"] });
  if (err) return res.status(400).json({ error: err });
  if (!EVENT_KINDS.includes(row.kind)) return res.status(400).json({ error: "kind must be repair, service, part or other" });
  if (row.happened_on > sched.today()) return res.status(400).json({ error: "That date is in the future" });
  if (row.cost != null && row.cost < 0) return res.status(400).json({ error: "cost can't be negative" });
  for (const k of ["vendor", "notes"]) if (row[k] != null) row[k] = String(row[k]).slice(0, k === "notes" ? 1000 : 120);
  res.status(201).json({ id: insert("item_events", { item_id: item.id, done_by: who(req), ...row }) });
});
app.delete("/api/item-events/:id", (req, res) => {
  const n = db.prepare("DELETE FROM item_events WHERE id=?").run(req.params.id).changes;
  res.status(n ? 200 : 404).json(n ? { ok: true } : { error: "not found" });
});
// HS2-3: what is expected to need replacing over the next 10 years, and how much to set aside each year.
app.get("/api/replacements", (req, res) => res.json(LIFE.forecast(db.prepare("SELECT * FROM items").all(), sched.today())));
// CR-3 (2026-12-07): the manual link is drawn as <a href> on the thing's sheet, so only an https link (or none) is stored; it used to take
// anything, javascript: included. Same rule as the paperwork finder's links (paperwork.js httpsUrl).
app.use("/api/items", (req, res, next) => {
  if ((req.method === "POST" || req.method === "PUT") && req.body && req.body.manual_url != null && String(req.body.manual_url).trim() !== "") {
    const s = String(req.body.manual_url).trim();
    if (!/^https:\/\/[^\s"'<>]+$/.test(s) || s.length > 400) return res.status(400).json({ error: "The manual link must be a web address starting with https://" });
    req.body.manual_url = s;
  }
  next();
});
crud(
  app, "items", "items",
  ["name", "category", "room", "brand", "model", "serial", "purchased_on", "price", "vendor", "warranty_until", "manual_url", "notes", "retired_on", "replacement_cost", "qty", "life_years"],
  { required: ["name"], dates: ["purchased_on", "warranty_until", "retired_on"], numbers: ["price", "replacement_cost", "qty", "life_years"] },
  // A new or edited thing is checked against the recall copy at once (a few ms), not at the next nightly sync.
  () => {
    try { recalls.matchAll(db); } catch (e) { console.error("recall match failed:", e.message); }
    try { walks.sync(db); } catch (e) { console.error("warranty walk sync failed:", e.message); }   // a new or moved warranty date
  }
);

// --- home inventory (2026-10-16, roadmap P.4): rooms + the same items, valued at replacement cost
// Items store their room by name: a rename carries them along, and names stay unique.
app.use("/api/rooms", (req, res, next) => {
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : null;
  if (!name || (req.method !== "POST" && req.method !== "PUT")) return next();
  const id = req.method === "PUT" ? Number(req.path.slice(1)) : null;
  if (db.prepare("SELECT 1 FROM rooms WHERE name=? AND id IS NOT ?").get(name, id)) return res.status(400).json({ error: `There is already a room called ${name}` });
  const old = id && db.prepare("SELECT name FROM rooms WHERE id=?").get(id);
  if (old && old.name !== name) db.prepare("UPDATE items SET room=? WHERE room=?").run(name, old.name);
  next();
});
crud(app, "rooms", "rooms", ["name", "sort", "walked_on", "notes"], { required: ["name"], dates: ["walked_on"], numbers: ["sort"] });

// What an item counts for: replacement cost if known, else what was paid, times quantity.
const itemValue = (i) => ((i.replacement_cost ?? i.price) || 0) * (i.qty || 1);

function inventory() {
  const rooms = db.prepare("SELECT * FROM rooms ORDER BY sort, name").all();
  const items = db.prepare("SELECT * FROM items WHERE retired_on IS NULL ORDER BY name").all();
  const photos = db.prepare("SELECT id, owner_id, mime FROM files WHERE owner_type='item' ORDER BY id").all();
  const byItem = {};
  for (const p of photos) (byItem[p.owner_id] ||= []).push(p);
  const known = new Set(rooms.map((r) => r.name));
  const row = (i) => {
    const files = byItem[i.id] || [];
    const pics = files.filter((f) => /^image\/(png|jpeg|gif|webp)$/.test(f.mime));
    return { ...i, value: itemValue(i), valued: (i.replacement_cost ?? i.price) != null, photo_ids: pics.map((p) => p.id), file_count: files.length };
  };
  const group = (r, list) => ({ ...r, items: list.map(row), total: list.reduce((s, i) => s + itemValue(i), 0), count: list.length });
  const out = rooms.map((r) => group(r, items.filter((i) => i.room === r.name)));
  const loose = items.filter((i) => !known.has(i.room));
  if (loose.length) out.push(group({ id: null, name: "Not in a room yet", sort: 9999 }, loose));
  return {
    rooms: out,
    total: items.reduce((s, i) => s + itemValue(i), 0),
    count: items.length,
    unvalued: items.filter((i) => (i.replacement_cost ?? i.price) == null).length,
    no_photo: items.filter((i) => !(byItem[i.id] || []).length).length,
  };
}
app.get("/api/inventory", (req, res) => res.json(inventory()));

// --- BB-8 (Floor plan B, 2026-12-03): the rooms drawn on Smart Home's floor plan are the household room list. House reads their names
// from Smart Home (127.0.0.1, family-core/planrooms.js) for the room picker. Items keep their room as free text: one whose room matches a
// plan room (any case) is "placed"; any other (blank, "Downstairs", an old name) is "not placed" until someone picks a room. Nothing is
// rewritten. Plan rooms missing from the inventory's room list are ADDED to it (never renamed or deleted), so a thing put in a plan room
// shows under that room in Inventory too.
const planLib = require("../../family-core/planrooms");
const planRooms = planLib.make();
function syncPlanRooms(list) {
  const have = new Set(db.prepare("SELECT name FROM rooms").pluck().all().map(planLib.norm));
  const add = db.prepare("INSERT INTO rooms (name, sort, notes) VALUES (?, 500, 'From the floor plan')");
  for (const r of list) if (!have.has(planLib.norm(r.name))) { add.run(r.name); have.add(planLib.norm(r.name)); }
}
planRooms.onChange((list) => { try { syncPlanRooms(list); } catch (e) { console.error("plan rooms sync:", e.message); } });
function planView() {
  const l = planRooms.list();
  const items = db.prepare("SELECT id, name, room, category FROM items WHERE retired_on IS NULL ORDER BY name").all();
  const count = {};
  const notPlaced = [];
  for (const i of items) {
    const m = planRooms.match(i.room);
    if (m) count[m] = (count[m] || 0) + 1; else notPlaced.push({ id: i.id, name: i.name, room: i.room || null, category: i.category || null });
  }
  return { drawn: l.drawn, known: l.known, rooms: l.rooms.map((r) => ({ ...r, things: count[r.name] || 0 })), not_placed: l.drawn ? notPlaced : [] };
}
app.get("/api/plan-rooms", (req, res) => { res.set("Cache-Control", "no-store"); res.json(planView()); });
// Smart Home's room panel asks here (direct local only: through the hub or the tunnel it is 403). Names and models, no prices or serials.
app.get("/api/local/room-things", (req, res) => {
  if (!planLib.directLocal(req)) return res.status(403).json({ error: "local only" });
  const want = planLib.norm(req.query.room);
  if (!want) return res.status(400).json({ error: "which room?" });
  const things = db.prepare("SELECT id, name, room, category, brand, model FROM items WHERE retired_on IS NULL AND room IS NOT NULL ORDER BY name").all()
    .filter((i) => planLib.norm(i.room) === want).slice(0, 50);
  res.json({ things });
});

// Spreadsheet for the insurer, one row per item.
app.get("/api/inventory/export.csv", (req, res) => {
  const q = (v) => (v == null ? "" : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const lines = [["Room", "Item", "Category", "Brand", "Model", "Serial", "Qty", "Purchased", "Price paid", "Replacement cost (each)", "Value counted", "Bought from", "Photos/files", "Notes"].join(",")];
  for (const r of inventory().rooms) for (const i of r.items) {
    lines.push([r.name, i.name, i.category, i.brand, i.model, i.serial, i.qty, i.purchased_on, i.price, i.replacement_cost, i.value, i.vendor, i.file_count, i.notes].map(q).join(","));
  }
  res.set("Content-Type", "text/csv; charset=utf-8");
  res.set("Content-Disposition", `attachment; filename="home-inventory-${sched.today()}.csv"`);
  res.send("\ufeff" + lines.join("\r\n"));
});

// Printable, self-contained page (photos embedded) - print it, or the monthly job turns it into a PDF
// with headless Edge (C:\Apps\scripts\backup-inventory.ps1) and copies it to Google Drive.
app.get("/api/inventory/export.html", (req, res) => {
  const inv = inventory();
  const e = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const usd = (n) => (n == null ? "" : Number(n).toLocaleString("en-US", { style: "currency", currency: "USD" }));
  const img = (id) => {
    const f = db.prepare("SELECT * FROM files WHERE id=?").get(id);
    try {
      const buf = fs.readFileSync(path.join(FILES_DIR, f.stored_name));
      return buf.length <= 4 * 1024 * 1024 ? `<img src="data:${f.mime};base64,${buf.toString("base64")}" alt="">` : "";
    } catch { return ""; }
  };
  const rooms = inv.rooms.filter((r) => r.count);
  res.set("Content-Type", "text/html; charset=utf-8");
  res.send(`<!doctype html><html><head><meta charset="utf-8"><title>Home inventory ${sched.today()}</title><style>
    body{font:12px/1.4 system-ui,sans-serif;color:#111;margin:24px} h1{font-size:22px;margin:0} h2{font-size:16px;margin:22px 0 6px;border-bottom:2px solid #111;page-break-after:avoid}
    table{width:100%;border-collapse:collapse} td,th{border-bottom:1px solid #ccc;padding:5px 6px;vertical-align:top;text-align:left} th{font-size:11px;text-transform:uppercase;color:#555}
    td.n{text-align:right;white-space:nowrap} tr{page-break-inside:avoid} .pics img{height:90px;margin:2px 4px 0 0;border:1px solid #ccc} .muted{color:#666}
  </style></head><body>
  <h1>Home inventory</h1>
  <p class="muted">Maple Grove · generated ${e(sched.today())} · ${inv.count} items · total ${e(usd(inv.total))} (replacement cost where known, else price paid; times quantity)${inv.unvalued ? ` · ${inv.unvalued} items without a value` : ""}</p>
  <table><tr><th>Room</th><th class="n">Items</th><th class="n">Value</th><th>Last walk-through</th></tr>
  ${rooms.map((r) => `<tr><td>${e(r.name)}</td><td class="n">${r.count}</td><td class="n">${e(usd(r.total))}</td><td>${e(r.walked_on || "")}</td></tr>`).join("")}</table>
  ${rooms.map((r) => `<h2>${e(r.name)} · ${e(usd(r.total))}</h2><table>
    <tr><th>Item</th><th>Details</th><th class="n">Qty</th><th class="n">Paid</th><th class="n">Replace (each)</th></tr>
    ${r.items.map((i) => `<tr><td><b>${e(i.name)}</b><br><span class="muted">${e(i.category)}</span></td>
      <td>${e([i.brand, i.model && `model ${i.model}`, i.serial && `serial ${i.serial}`].filter(Boolean).join(" · "))}${i.purchased_on ? `<br>bought ${e(i.purchased_on)}${i.vendor ? ` from ${e(i.vendor)}` : ""}` : ""}${i.notes ? `<br><span class="muted">${e(i.notes)}</span>` : ""}
        <div class="pics">${i.photo_ids.map(img).join("")}</div></td>
      <td class="n">${i.qty}</td><td class="n">${e(usd(i.price))}</td><td class="n">${e(usd(i.replacement_cost))}</td></tr>`).join("")}</table>`).join("")}
  </body></html>`);
});

// --- projects
app.get("/api/projects", (req, res) => res.json(projectsList()));
app.get("/api/projects/:id", (req, res) => {
  const p = db.prepare("SELECT * FROM projects WHERE id=?").get(req.params.id);
  if (!p) return res.status(404).json({ error: "not found" });
  res.json({
    ...p,
    cost_mid: estMid(p),
    todos: db.prepare("SELECT * FROM project_todos WHERE project_id=? ORDER BY done_on IS NOT NULL, COALESCE(due_on,'9999'), id").all(p.id),
    files: filesFor("project", p.id),
  });
});
// category / method / cost_low-high came with the imported project backlog (migration 003).
const PROJECT_CATEGORIES = new Set(["Exterior", "Interior", "Systems", "Safety", "Outdoor"]);
app.use("/api/projects", (req, res, next) => {
  const b = req.body || {};
  if ((req.method === "POST" || req.method === "PUT") && b.method && !["diy", "contractor"].includes(b.method)) {
    return res.status(400).json({ error: "method must be diy or contractor" });
  }
  if ((req.method === "POST" || req.method === "PUT") && b.category && !PROJECT_CATEGORIES.has(b.category)) {
    return res.status(400).json({ error: "unknown category" });
  }
  next();
});
// `budget` and the expenses table (paid / committed / quoted) are no longer used: the
// user wanted estimates to rank projects by, not spend tracking (2026-10-08).
crud(app, "projects", "projects", ["name", "status", "started_on", "target_on", "notes", "category", "method", "cost_low", "cost_high"], {
  required: ["name"], dates: ["started_on", "target_on"], numbers: ["cost_low", "cost_high"],
}, (id, req) => { if (req.body && "status" in req.body) db.prepare("UPDATE projects SET done_on = CASE WHEN status = 'done' THEN COALESCE(done_on, ?) END WHERE id = ?").run(sched.today(), id); });   // House experiments: the day it was saved as done
crud(app, "todos", "project_todos", ["project_id", "title", "due_on", "done_on", "notes"], {
  required: ["project_id", "title"], dates: ["due_on", "done_on"], numbers: ["project_id"],
});

// --- decision notebook (2026-10-27, roadmap X.2): one page per purchase or project decision
// Installed price = (price + accessories) plus sales tax, plus installation (labour is not taxed here).
function installed(o, rate) {
  if (o.price == null && o.accessories == null && o.install == null) return null;
  return ((o.price || 0) + (o.accessories || 0)) * (1 + rate / 100) + (o.install || 0);
}

function decisionDetail(id) {
  const d = db.prepare("SELECT * FROM decisions WHERE id=?").get(id);
  if (!d) return null;
  const criteria = db.prepare("SELECT * FROM decision_criteria WHERE decision_id=? ORDER BY kind = 'nice', sort, id").all(d.id);
  const opts = db.prepare("SELECT * FROM decision_options WHERE decision_id=? ORDER BY sort, id").all(d.id);
  const scores = {};
  for (const s of db.prepare("SELECT s.* FROM decision_scores s JOIN decision_options o ON o.id = s.option_id WHERE o.decision_id=?").all(d.id))
    (scores[s.option_id] ||= {})[s.criterion_id] = s.score;
  const musts = criteria.filter((c) => c.kind === "must");
  const nices = criteria.filter((c) => c.kind === "nice");
  const most = nices.reduce((s, c) => s + 5 * c.weight, 0);
  const options = opts.map((o) => {
    const sc = scores[o.id] || {};
    const failed = musts.filter((c) => sc[c.id] === 0).map((c) => c.name);
    const unknown = musts.filter((c) => sc[c.id] == null).map((c) => c.name);
    const got = nices.reduce((s, c) => s + (sc[c.id] ?? 0) * c.weight, 0);
    return {
      ...o, scores: sc,
      tax: o.price == null && o.accessories == null ? null : ((o.price || 0) + (o.accessories || 0)) * d.tax_rate / 100,
      installed: installed(o, d.tax_rate),
      must: failed.length ? "fail" : unknown.length ? "unknown" : "pass", failed, unknown,
      // Weighted nice-to-have score, % of the most possible; unscored counts as 0.
      score: most ? Math.round((got / most) * 100) : null,
      scored: nices.filter((c) => sc[c.id] != null).length,
    };
  });
  // Rank: meets every must first (a failed must last), then the best score, then the cheapest installed.
  const mustOrder = { pass: 0, unknown: 1, fail: 2 };
  [...options]
    .sort((a, b) => mustOrder[a.must] - mustOrder[b.must] || (b.score ?? -1) - (a.score ?? -1) || (a.installed ?? 1e12) - (b.installed ?? 1e12))
    .forEach((o, i) => (o.rank = i + 1));
  const picked = options.find((o) => o.id === d.picked_option_id) || null;
  return {
    ...d, picked_option_id: picked ? picked.id : null, picked_name: picked ? picked.name : null,
    criteria, options, nice_total: most,
    project: d.project_id ? db.prepare("SELECT id, name FROM projects WHERE id=?").get(d.project_id) || null : null,
    item: d.item_id ? db.prepare("SELECT id, name FROM items WHERE id=?").get(d.item_id) || null : null,
    files: filesFor("decision", d.id),
  };
}

app.get("/api/decisions", (req, res) => {
  res.json(
    db.prepare(
      `SELECT d.id, d.title, d.status, d.decided_on, d.created_at, d.project_id, o.name AS picked_name,
              (SELECT COUNT(*) FROM decision_options x WHERE x.decision_id = d.id) AS options,
              (SELECT COUNT(*) FROM decision_criteria x WHERE x.decision_id = d.id) AS criteria
         FROM decisions d LEFT JOIN decision_options o ON o.id = d.picked_option_id
        ORDER BY CASE d.status WHEN 'open' THEN 0 WHEN 'decided' THEN 1 ELSE 2 END, COALESCE(d.decided_on, d.created_at) DESC, d.id DESC`
    ).all()
  );
});
app.get("/api/decisions/:id", (req, res) => {
  const d = decisionDetail(req.params.id);
  return d ? res.json(d) : res.status(404).json({ error: "not found" });
});
// Values the schema CHECKs, answered as a 400 instead of a constraint error; links must be web addresses.
const ONE_OF = { status: ["open", "decided", "dropped"], kind: ["must", "nice"] };
app.use(["/api/decisions", "/api/decision-criteria", "/api/decision-options"], (req, res, next) => {
  const b = req.body || {};
  if (req.method !== "POST" && req.method !== "PUT") return next();
  for (const [f, ok] of Object.entries(ONE_OF)) if (b[f] && !ok.includes(b[f])) return res.status(400).json({ error: `${f} must be one of ${ok.join(", ")}` });
  if (b.weight != null && b.weight !== "" && !(Number.isInteger(Number(b.weight)) && b.weight >= 1 && b.weight <= 5)) return res.status(400).json({ error: "weight must be 1 to 5" });
  if (b.tax_rate != null && b.tax_rate !== "" && !(Number(b.tax_rate) >= 0 && Number(b.tax_rate) <= 20)) return res.status(400).json({ error: "tax_rate is a percent, 0 to 20" });
  if (b.url && !/^https?:\/\/\S+$/i.test(String(b.url).trim())) return res.status(400).json({ error: "url must start with http:// or https://" });
  next();
});
crud(
  app, "decisions", "decisions",
  ["title", "problem", "constraints", "status", "tax_rate", "why", "change_mind", "watch_query", "watch_target", "project_id", "item_id"],
  { required: ["title"], numbers: ["tax_rate", "watch_target", "project_id", "item_id"] },
  (id, req) => { if (req.method === "POST") db.prepare("UPDATE decisions SET created_by=? WHERE id=?").run(who(req), id); }
);
crud(app, "decision-criteria", "decision_criteria", ["decision_id", "name", "kind", "weight", "sort"], {
  required: ["decision_id", "name"], numbers: ["decision_id", "weight", "sort"],
});
crud(app, "decision-options", "decision_options", ["decision_id", "name", "url", "price", "accessories", "install", "notes", "sort"], {
  required: ["decision_id", "name"], numbers: ["decision_id", "price", "accessories", "install", "sort"],
});

// One score: { option_id, criterion_id, score } (must: 1 meets / 0 doesn't; nice: 0-5); score null clears it.
app.put("/api/decisions/:id/scores", (req, res) => {
  const { option_id, criterion_id, score } = req.body || {};
  const o = db.prepare("SELECT id FROM decision_options WHERE id=? AND decision_id=?").get(option_id, req.params.id);
  const c = db.prepare("SELECT id, kind FROM decision_criteria WHERE id=? AND decision_id=?").get(criterion_id, req.params.id);
  if (!o || !c) return res.status(404).json({ error: "option or criterion not in this decision" });
  if (score === null || score === "") {
    db.prepare("DELETE FROM decision_scores WHERE option_id=? AND criterion_id=?").run(o.id, c.id);
    return res.json({ ok: true });
  }
  const n = Number(score);
  if (!Number.isInteger(n) || n < 0 || n > (c.kind === "must" ? 1 : 5)) return res.status(400).json({ error: c.kind === "must" ? "a must-have is 1 (meets it) or 0 (doesn't)" : "score must be 0 to 5" });
  db.prepare("INSERT INTO decision_scores (option_id, criterion_id, score) VALUES (?,?,?) ON CONFLICT(option_id, criterion_id) DO UPDATE SET score=excluded.score").run(o.id, c.id, n);
  res.json({ ok: true });
});

// Pick: { option_id, why }. option_id null reopens the decision (the why is kept).
app.post("/api/decisions/:id/decide", (req, res) => {
  const d = db.prepare("SELECT id FROM decisions WHERE id=?").get(req.params.id);
  if (!d) return res.status(404).json({ error: "not found" });
  const { option_id, why } = req.body || {};
  if (option_id == null) {
    db.prepare("UPDATE decisions SET status='open', picked_option_id=NULL, decided_on=NULL WHERE id=?").run(d.id);
    return res.json({ ok: true });
  }
  if (!db.prepare("SELECT 1 FROM decision_options WHERE id=? AND decision_id=?").get(option_id, d.id)) return res.status(404).json({ error: "option not in this decision" });
  const w = typeof why === "string" && why.trim() ? why.trim() : null;
  db.prepare("UPDATE decisions SET status='decided', picked_option_id=?, why=COALESCE(?, why), decided_on=? WHERE id=?").run(option_id, w, sched.today(), d.id);
  res.json({ ok: true });
});

// The pick becomes a thing in Things (price = what it cost before tax), linked both ways.
app.post("/api/decisions/:id/to-things", (req, res) => {
  const d = decisionDetail(req.params.id);
  if (!d) return res.status(404).json({ error: "not found" });
  if (!d.picked_option_id) return res.status(400).json({ error: "Pick an option first." });
  if (d.item) return res.status(400).json({ error: `Already in Things as ${d.item.name}.` });
  const o = d.options.find((x) => x.id === d.picked_option_id);
  const notes = [`Chosen in the decision "${d.title}".`, d.why && `Why: ${d.why}`, o.url && `Link: ${o.url}`].filter(Boolean).join("\n");
  const id = insert("items", { name: o.name, price: o.price ?? null, notes });
  db.prepare("UPDATE decisions SET item_id=? WHERE id=?").run(id, d.id);
  try { recalls.matchAll(db); } catch (e) { console.error("recall match failed:", e.message); }
  res.status(201).json({ id });
});

// --- files on things, projects and decisions (CR-18, 2026-12-08): family-core/uploads.js owned(): the same `files` table and data/files,
// now photos (JPEG / PNG / WebP / GIF) and PDFs only, the first bytes must match the type, random stored names, 25 MB, 50 per owner.
// Files stored before keep downloading (anything but a photo / PDF as an attachment). The orphans route must stay above the mount (/:id).
const FILES = uploads.owned({ express, db, dir: FILES_DIR, maxBytes: MAX_UPLOAD, owners: {
  item: (id) => db.prepare("SELECT 1 FROM items WHERE id=?").get(id),
  project: (id) => db.prepare("SELECT 1 FROM projects WHERE id=?").get(id),
  decision: (id) => db.prepare("SELECT 1 FROM decisions WHERE id=?").get(id),
} });
// HS2-11: file records whose file is gone, and files on disk that no record points to (read-only; nothing is deleted).
app.get("/api/files/orphans", (req, res) => {
  const rows = db.prepare("SELECT id, owner_type, owner_id, filename, stored_name FROM files").all();
  const known = new Set(rows.map((r) => r.stored_name));
  const onDisk = fs.readdirSync(FILES_DIR, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name);
  res.json({
    missing: rows.filter((r) => !fs.existsSync(path.join(FILES_DIR, r.stored_name))).map((r) => ({ id: r.id, owner_type: r.owner_type, owner_id: r.owner_id, filename: r.filename })),
    stray: onDisk.filter((n) => !known.has(n)).slice(0, 200),
  });
});
FILES.mount(app, { route: "/api/files" });   // POST ?owner_type=&owner_id=&filename=, GET /:id, DELETE /:id

// ---------------------------------------------------------------- paperwork finder (2026-10-24, src/paperwork.js)
// The runner (Assistant\runner\paperwork.js, as Alex) looks up manuals and warranty terms on the web; what it finds waits here as a
// suggestion until someone taps Add. The runner's door is a token file; the browser's doors are the finds list, Add / Undo / Dismiss
// (anyone in House) and "Look now", which costs one of Alex's Ask questions, so it is for Alex and Sam (by Access email) only.
const RUNNER_TOKEN_FILE = path.join(DATA_DIR, "runner-token.txt");
function runnerToken() {
  try { const t = fs.readFileSync(RUNNER_TOKEN_FILE, "utf8").trim(); if (t.length >= 32) return t; } catch { /* make one */ }
  const t = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(RUNNER_TOKEN_FILE, t + "\n");
  return t;
}
runnerToken();      // make the file at start: the runner READS it to know where to knock, so waiting for its first call (2026-10-24 to 10-30) meant the paperwork finder never ran
function runnerAuth(req, res, next) {
  const got = Buffer.from(String(req.get("x-runner-token") || "")), want = Buffer.from(runnerToken());
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return res.status(403).json({ error: "runner only" });
  next();
}
// Through the hub the browser's Host is the hub's (apps.family.example), which the hub passes on as X-Forwarded-Host: it replaces Host with
// this app's own 127.0.0.1:7801. So an Origin is the same site when it matches either (the app listens on loopback only, so the header is the hub's).
// HS2-8: Recently deleted (things, projects, decisions) for 30 days.
app.get("/api/trash", (req, res) => res.json(trashLib.list(db)));
app.post("/api/trash/:id/restore", (req, res) => {
  if (!sameOrigin(req)) return res.status(403).json({ error: "bad origin" });
  const r = trashLib.restore(db, Number(req.params.id), { filesDir: FILES_DIR, trashDir: TRASH_DIR });
  if (!r) return res.status(409).json({ error: "That one cannot be restored (it is gone, or its place was taken)." });
  res.json({ ok: true, ...r });
});
const sameOrigin = (req) => {
  const o = req.get("origin");
  if (!o) return true;
  try { const h = new URL(o).host; return h === req.get("x-forwarded-host") || h === req.get("host"); } catch { return false; }
};
const reply = (res, r) => res.status(r.status || 200).json(r.error ? { error: r.error } : r);
app.post("/api/runner/paperwork/claim", runnerAuth, (req, res) => res.json(paperwork.claim(db)));
app.post("/api/runner/paperwork/:id", runnerAuth, (req, res) => reply(res, paperwork.finish(db, Number(req.params.id), req.body)));
app.get("/api/finds", (req, res) => res.json({ pending: paperwork.pending(db), status: paperwork.status(db) }));
// HS-7: consumable parts per thing (src/parts.js): suggestions from the same nightly run; Add / Undo / Dismiss / Restore like paperwork finds.
app.get("/api/part-finds", (req, res) => res.json({ pending: partsLib.pending(db) }));
for (const [verb, fn] of [["apply", partsLib.apply], ["undo", partsLib.undo], ["dismiss", partsLib.dismiss], ["restore", partsLib.restore]]) {
  app.post(`/api/part-finds/:id/${verb}`, (req, res) => reply(res, sameOrigin(req) ? fn(db, Number(req.params.id), who(req)) : { status: 403, error: "Not allowed." }));
}
app.get("/api/parts", (req, res) => res.json({ parts: partsLib.storeList(db) }));
app.delete("/api/parts/:id", (req, res) => reply(res, sameOrigin(req) ? partsLib.remove(db, Number(req.params.id)) : { status: 403, error: "Not allowed." }));
// HS2-4: "Read this photo" (a person is waiting, so the runner polls every few seconds; src/nameplate.js).
app.post("/api/runner/nameplate/claim", runnerAuth, (req, res) => res.json(nameplate.claim(db, FILES_DIR)));
app.post("/api/runner/nameplate/:id", runnerAuth, (req, res) => reply(res, nameplate.finish(db, Number(req.params.id), req.body)));
app.get("/api/items/:id/reads", (req, res) => res.json(nameplate.forItem(db, Number(req.params.id))));
app.post("/api/items/:id/read-photo", (req, res) => {
  if (!sameOrigin(req)) return res.status(403).json({ error: "bad origin" });
  reply(res, nameplate.request(db, Number(req.params.id), Number((req.body || {}).file_id), who(req)));
});
app.post("/api/reads/:id/apply", (req, res) => reply(res, sameOrigin(req) ? nameplate.apply(db, Number(req.params.id), who(req)) : { status: 403, error: "bad origin" }));
app.post("/api/reads/:id/dismiss", (req, res) => reply(res, sameOrigin(req) ? nameplate.dismiss(db, Number(req.params.id)) : { status: 403, error: "bad origin" }));
app.post("/api/finds/request", (req, res) => {
  const email = String(req.get("Cf-Access-Authenticated-User-Email") || "").toLowerCase();
  if (!(PEOPLE.find(email) || {}).adult || !sameOrigin(req)) return res.status(403).json({ error: "Only Alex and Sam can start a look-up." });
  res.json(paperwork.request(db));
});
for (const [verb, fn] of [["apply", paperwork.apply], ["undo", paperwork.undo], ["dismiss", paperwork.dismiss], ["restore", paperwork.restore]]) {
  app.post(`/api/finds/:id/${verb}`, (req, res) => reply(res, sameOrigin(req) ? fn(db, Number(req.params.id), who(req)) : { status: 403, error: "Not allowed." }));
}

// ---------------------------------------------------------------- recalls (2026-10-27, roadmap F.1, src/recalls.js)
// The CPSC copy syncs itself once a day; a match waits as a suggestion until someone says whether it is ours (anyone in House).
app.get("/api/recalls", (req, res) => res.json(recalls.overview(db)));
for (const [verb, state] of [["mine", "mine"], ["not-mine", "not_mine"], ["undo", "pending"]]) {
  app.post(`/api/recall-matches/:id/${verb}`, (req, res) => reply(res, sameOrigin(req) ? recalls.decide(db, Number(req.params.id), state, who(req)) : { status: 403, error: "Not allowed." }));
}

// ---------------------------------------------------------------- experiments (2026-12-12, src/experiments.js): Alex + Sam only
const experiments = require("./experiments").make(db, { event: (b) => require("../../access/hubpush").event(b) });
const adultOnly = (req, res, next) => ((PEOPLE.find(req.get("Cf-Access-Authenticated-User-Email") || "") || {}).adult ? next() : res.status(403).json({ error: "Experiments are for Alex and Sam." }));
const writeOk = (req, res, next) => (sameOrigin(req) ? next() : res.status(403).json({ error: "bad origin" }));
// House alone, step 2: the meter's "was this a trip?" questions (Alex + Sam). Yes = a trip id or a name; No; undo puts it back.
app.get("/api/away/:id/trips", adultOnly, async (req, res) => { const a = db.prepare("SELECT * FROM away_asks WHERE id = ?").get(Number(req.params.id)); if (!a) return res.status(404).json({ error: "not found" }); res.json({ trips: await experiments.tripChoices(a) }); });
app.post("/api/away/:id/answer", adultOnly, writeOk, async (req, res) => { const r = await experiments.answerAway(Number(req.params.id), req.body || {}, who(req)); reply(res, r); if (r.ok) experiments.judge(sched.today()).catch(() => {}); });
app.post("/api/away/:id/no", adultOnly, writeOk, async (req, res) => reply(res, await experiments.answerAway(Number(req.params.id), { answer: "no" }, who(req))));
app.post("/api/away/:id/undo", adultOnly, writeOk, (req, res) => reply(res, experiments.undoAway(Number(req.params.id))));
app.get("/api/experiments", adultOnly, async (req, res) => res.json(await experiments.list(sched.today())));
app.post("/api/experiments", adultOnly, writeOk, (req, res) => reply(res, experiments.add(req.body || {}, who(req))));
app.delete("/api/experiments/:id", adultOnly, writeOk, (req, res) => reply(res, experiments.remove(Number(req.params.id))));
app.put("/api/experiments/:id/guess", adultOnly, writeOk, (req, res) => reply(res, experiments.setGuess(Number(req.params.id), (req.body || {}).guess_kwh)));
// House alone (2026-12-12): Energy's "on its own" line reads this over loopback (no proxy header); through the hub only Alex + Sam
// (it says when the house was empty).
app.get("/api/house-alone", (req, res, next) => (req.get("X-Forwarded-Prefix") ? adultOnly(req, res, next) : next()), (req, res) => res.json(experiments.aloneFeed()));
app.post("/api/experiment-suggestions/skip", adultOnly, writeOk, (req, res) => reply(res, experiments.skip((req.body || {}).source)));
app.post("/api/experiment-suggestions/unskip", adultOnly, writeOk, (req, res) => reply(res, experiments.unskip((req.body || {}).source)));

// ---------------------------------------------------------------- the house in 3D (2026-12-14, src/scans.js): room scans on the floor plan
const scans3d = require("./scans").make({ db, planRooms, PEOPLE, who, sameOrigin, dataDir: DATA_DIR, today: sched.today });
scans3d.mount(app);
// Step 2: walk-through videos trained on the desktop's graphics card through the hub's GPU job runner (src/scanvideos.js)
const scanVideos = require("./scanvideos").make({ db, planRooms, PEOPLE, who, sameOrigin, scansDir: scans3d.dir(), today: sched.today });
scanVideos.mount(app);
// The splat viewer (Spark, MIT, three.js): served from node_modules, never copied into public\ (3 MB; the 3D page loads it, nothing else does).
const VENDOR = { "spark.module.min.js": ["@sparkjsdev/spark", "dist", "spark.module.min.js"], "three.module.js": ["three", "build", "three.module.js"], "three.core.js": ["three", "build", "three.core.js"] };
app.get("/vendor/:file", (req, res, next) => {
  const parts = VENDOR[req.params.file];
  if (!parts) return next();
  res.set("Cache-Control", "private, max-age=86400");
  res.type("text/javascript").sendFile(path.join(__dirname, "..", "node_modules", ...parts));
});

app.use("/api", (req, res) => res.status(404).json({ error: "no such endpoint" }));
app.use((err, req, res, next) => {
  console.error(err);
  const status = err.status || err.statusCode || 500;
  res.status(status).json({ error: status === 413 ? "file too large (25 MB max)" : err.message || "server error" });
});

// ---------------------------------------------------------------- feed (LAN, read-only)

const feed = express();
feed.use((req, res, next) => { if (req.body === undefined) req.body = {}; next(); });   // Express 5 leaves req.body undefined when nothing is parsed; 4 gave {}
feed.disable("x-powered-by");
feed.get("/healthz", (req, res) => res.json({ ok: true }));
feed.get("/api/due", (req, res) => res.json(dueFeed()));
feed.use((req, res) => res.status(404).json({ error: "read-only feed: /api/due only" }));

if (require.main === module) {
  require("./backup").schedule();
  weather.start();
  if (process.env.HOUSE_STORMS !== "off") { airFeed.refresh(); setInterval(() => airFeed.refresh(), 2 * 3600 * 1000).unref(); }   // HS2-12: every 2 hours
  if (process.env.HOUSE_STORMS !== "off") { stormFeed.refresh(); setInterval(() => stormFeed.refresh(), 10 * 60 * 1000).unref(); }   // HS2-7: every 10 minutes (a warning is short-lived)
  recalls.schedule(db);
  experiments.start(sched.today);   // judge each experiment once its 28 days are over (Energy on loopback), hourly
  planRooms.start();   // BB-8: the floor plan's room names from Smart Home, every minute
  scanVideos.start();   // House in 3D step 2: hand videos to the hub's GPU queue and fetch trained splats, every 5 minutes
  setTimeout(() => { dryerFeed.refresh(); waterFeed.refresh(); }, 20e3).unref(); setInterval(() => { dryerFeed.refresh(); waterFeed.refresh(); }, 30 * 60e3).unref();   // the dryer breathing test (2026-12-12)
  const purgeAll = () => { trashLib.purge(db, { trashDir: TRASH_DIR }); sweepTaskPhotos(); };   // HS2-8, BB-2
  try { purgeAll(); setInterval(() => { try { purgeAll(); } catch { /* next time */ } }, 6 * 3600 * 1000).unref(); } catch (e) { console.error("trash purge:", e.message); }
  app.listen(PORT, HOST, (err) => { if (err) throw err; console.log(`House on http://${HOST}:${PORT}`); });
  if (FEED_PORT) feed.listen(FEED_PORT, "0.0.0.0", (err) => { if (err) throw err; console.log(`House due-feed on 0.0.0.0:${FEED_PORT}`); });
}

module.exports = { app, feed, dueFeed, planRooms, scanVideos, sweepTaskPhotos, dryerFeed, waterFeed, experiments };
