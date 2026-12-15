/*
 * server.js - To-do. Scaffolded 2026-10-31 by C:\Apps\scripts\new-app.ps1, built out the same day (plan: C:\Apps\TODO-APP-PLAN.md).
 *
 * 127.0.0.1 only; reached through the family hub (apps.family.example/todo/). Follows C:\Apps\shared\STYLE.md:
 * relative URLs in the page, /_shared mounted before anything else, static files from an allowlist (public\ only,
 * never the app folder), text assets sent `private, no-cache`.
 *
 * Who may do what is decided HERE (perms.js), from the viewer's Access email looked up in C:\Apps\access\people.json.
 * No email, or one not in that file, gets 401.
 */
const path = require("path");
const express = require("express");
const { db, migrate } = require("./db");
const T = require("./time");
const S = require("./store");
const Sch = require("./scheduler");

const PORT = Number(process.env.PORT || 7803);
const HOST = process.env.HOST || "127.0.0.1";

const applied = migrate();
if (applied.length) console.log("migrations applied:", applied.join(", "));

// Pushes go through the hub (access\hubpush.js). Tests replace this with app.locals.send.
const hubpush = () => require(process.env.HUBPUSH_MODULE || path.join(__dirname, "..", "..", "access", "hubpush"));
const defaultSend = async (m) => hubpush().pushAlex(m);

const app = express();
// CR.1 step 3 (2026-12-14): the signed viewer in report mode (access/viewer.js; counts in data/viewer-report.json, Tech row "Signed viewer").
app.use(require("../../access/viewer").forApp("todo", require("./db").DATA_DIR));
app.use((req, res, next) => { if (req.body === undefined) req.body = {}; next(); });   // Express 5 leaves req.body undefined when nothing is parsed; 4 gave {}
app.disable("x-powered-by");
app.locals.send = defaultSend;
// Kids loop (2026-12-02): a kid who finishes a task gets one "well done" toast on their own device (hub cheer, access\hubpush.js). Tests replace it.
app.locals.cheer = async (m) => hubpush().cheer(m);
app.use(express.json({ limit: "100kb" }));
// The service worker is generated (family-core/sw.js): the cache name is a hash of public\, so a changed file always refreshes clients.
// Mounted before the static files. The old todo-v5 cache is deleted by the worker's activate step. Never keeps /api/ answers.
app.get("/sw.js", require("../../family-core/sw").handler({ publicDir: path.join(__dirname, "..", "public"), name: "todo",
  shell: ["./", "index.html", "styles.css", "app.js", "parse.js", "fx.js", "v3.js", "icon.svg", "manifest.webmanifest", "_shared/family.css", "_shared/nav.js"] }));
// Family design system at _shared/ (mounted FIRST) and public\ only (never the app folder: it holds .env, the database and the source),
// no-cache. family-core/static.js; SHARED_DIR overrides the shared folder (tests set it). No gate sits between them.
require("../../family-core/static").mount(app, express, { root: path.join(__dirname, "..") });

// The person asking, from Cloudflare Access (the hub passes the header through), looked up in people.json.
app.use((req, res, next) => {
  req.v = S.viewer(req.get("Cf-Access-Authenticated-User-Email"));
  next();
});
const needPerson = (req, res, next) => (req.v ? next() : res.status(401).json({ error: "Sign in with your family account to use To-do." }));

app.get("/healthz", (req, res) => res.json({ ok: true }));
app.get("/api/agent", (req, res) => res.sendFile(path.join(__dirname, "..", "agent.json")));

// Cheap, no login: the hub's home tile reads this. Counts only, no titles or names.
// "Your 2026" on Family HQ (2026-12-10, Hub/src/year.js): { cards, family }. The viewer's OWN finished tasks (done by them) and their
// busiest month; family = tasks the household finished. Counts only, no titles (a task can be private to its person).
app.get("/api/year", (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!req.v) return res.status(401).json({ error: "Sign in first." });
  const y = Number(req.query.y || T.today().slice(0, 4));
  if (!Number.isInteger(y) || y < 2000 || y > 2100) return res.status(400).json({ error: "y must look like 2026" });
  const rows = db.prepare("SELECT done_by, done_at FROM tasks WHERE done_at IS NOT NULL AND deleted_at IS NULL AND COALESCE(skipped, 0) = 0 AND done_at >= ? AND done_at < ?")
    .all(`${y - 1}-12-31`, `${y + 1}-01-02`).map((r) => ({ by: String(r.done_by || "").toLowerCase(), day: require("../../family-core/time").localDate(r.done_at) })).filter((r) => r.day.startsWith(String(y)));
  const mine = rows.filter((r) => r.by === req.v.email);
  const cards = [];
  if (mine.length) {
    cards.push({ big: mine.length.toLocaleString("en-US"), small: `to-do${mine.length === 1 ? "" : "s"} you finished` });
    const months = mine.reduce((m, r) => ((m[r.day.slice(0, 7)] = (m[r.day.slice(0, 7)] || 0) + 1), m), {});
    const top = Object.entries(months).sort((a, b) => b[1] - a[1])[0];
    if (top && mine.length > 1) cards.push({ big: new Date(top[0] + "-15T12:00:00Z").toLocaleDateString("en-US", { month: "long", timeZone: "UTC" }), small: `your busiest month: ${top[1]} finished` });
  }
  res.json({ year: y, cards, family: rows.length ? [{ big: rows.length.toLocaleString("en-US"), small: "to-dos finished by the family" }] : [] });
});

app.get("/api/summary", (req, res) => {
  const t = T.today();
  const open = db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE done_at IS NULL AND deleted_at IS NULL").get().n;
  const overdue = db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE done_at IS NULL AND deleted_at IS NULL AND due_date < ?").get(t).n;
  res.json({ count: open, open, overdue, latest: open ? null : "Nothing to do." });
});

// Hub search: the viewer's OWN open tasks (title/notes), same permission filter as the task list.
app.get("/api/search", (req, res) => {
  const q = String(req.query.q || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 60).toLowerCase();
  if (q.length < 2 || !req.v) return res.json({ results: [] });
  const hit = S.list(req.v, { scope: "mine", open: true }).filter((t) => (String(t.title || "") + " " + String(t.notes || "")).toLowerCase().includes(q)).slice(0, 8);
  res.json({ results: hit.map((t) => ({ kind: "Task", title: String(t.title || "").slice(0, 90), detail: t.due_date ? "due " + t.due_date : "", link: "#task=" + t.id })) });
});

app.get("/api/me", (req, res) => res.json(req.v ? { email: req.v.email, name: req.v.name, adult: req.v.adult, kid: req.v.kid } : { email: null, name: null, adult: false, kid: false }));

// Who a task may be given to: an adult sees everyone, a kid only themselves.
app.get("/api/people", needPerson, (req, res) => {
  const all = S.people();
  res.json({ people: req.v.adult ? all : all.filter((p) => p.email === req.v.email), today: T.today(), now: T.nowTime() });
});

// ---- tasks
app.get("/api/tasks", needPerson, (req, res) => {
  const scope = req.query.view === "family" ? "family" : "mine";
  const doneSince = req.query.done === "today" ? new Date(Date.now() - 36 * 3600e3).toISOString() : null;
  let tasks = S.list(req.v, { scope, assignee: req.query.assignee || null, open: req.query.open !== "0", doneSince });
  if (doneSince) tasks = tasks.filter((t) => !t.done_at || T.today(new Date(t.done_at)) === T.today()); // "done today" in OUR today
  const out = { today: T.today(), now: T.nowTime(), tasks };
  if (scope === "family") out.kids = S.familySummary(T.today());
  if (scope === "mine" && req.v.kid) out.progress = S.progress(req.v.email);   // TD-4: a kid's own streak / ring; nobody else's
  if (req.v.kid || scope === "family") out.goal = S.goalFor(req.v);              // TD2-6: a kid gets the total and their own count only
  res.json(out);
});
app.get("/api/tasks/:id", needPerson, (req, res) => res.json(S.get(req.v, Number(req.params.id))));
app.post("/api/tasks", needPerson, (req, res) => res.status(201).json((r => (Array.isArray(r) ? { tasks: r } : r))(S.create(req.v, req.body || {}))));
app.patch("/api/tasks/:id", needPerson, (req, res) => res.json(S.update(req.v, Number(req.params.id), req.body || {})));
app.delete("/api/tasks/:id", needPerson, (req, res) => res.json(S.remove(req.v, Number(req.params.id))));
app.post("/api/tasks/:id/restore", needPerson, (req, res) => res.json(S.restore(req.v, Number(req.params.id))));
app.post("/api/tasks/:id/note", needPerson, (req, res) => {
  const id = Number(req.params.id);
  const out = S.addNote(req.v, id, req.body && req.body.text);
  Sch.pushNote({ row: S.rowOf(id), writer: req.v, text: req.body && req.body.text, send: app.locals.send }).catch((e) => console.error("note push:", e.message));
  res.json(out);
});
app.post("/api/tasks/:id/check/:item", needPerson, (req, res) => res.json(S.toggleItem(req.v, Number(req.params.id), Number(req.params.item), !!(req.body && req.body.done))));

function afterFinish(r, v) {
  Sch.pushDone({ row: r.row, send: app.locals.send }).catch((e) => console.error("done push:", e.message));
  if (v && v.kid && r.row && r.row.done_by === v.email) {
    Promise.resolve(app.locals.cheer({ to: v.email, app: "todo", what: `Nice work: ${String(r.row.title).slice(0, 80)} done!`, key: `todo-done-${r.row.id}`, link: "/todo/" }))
      .catch((e) => console.error("cheer:", e.message));
  }
}
app.post("/api/tasks/:id/done", needPerson, (req, res) => {
  const r = S.finish(req.v, Number(req.params.id));
  afterFinish(r, req.v);
  res.json({ ok: true, id: r.task.id, task: r.task, next: r.next });
});
app.post("/api/tasks/:id/skip", needPerson, (req, res) => {
  const r = S.finish(req.v, Number(req.params.id), { skip: true });
  res.json({ ok: true, id: r.task.id, task: r.task, next: r.next });
});
app.post("/api/tasks/:id/time-request", needPerson, (req, res) => {
  const r = S.askTime(req.v, Number(req.params.id), req.body || {});
  Sch.pushTimeAsk({ request: r.request, row: r.row, send: app.locals.send }).catch((e) => console.error("time-ask push:", e.message));
  res.status(201).json({ ok: true, task: r.task });
});
app.post("/api/tasks/:id/time-request/decide", needPerson, (req, res) => {
  const b = req.body || {};
  const r = S.decideTime(req.v, Number(req.params.id), !!b.approve, b.note);
  Sch.pushTimeAnswer({ request: r.request, row: r.row, approved: r.approved, send: app.locals.send }).catch((e) => console.error("time-answer push:", e.message));
  res.json({ ok: true, task: r.task });
});
app.delete("/api/tasks/:id/time-request", needPerson, (req, res) => res.json({ ok: true, task: S.withdrawTime(req.v, Number(req.params.id)) }));
app.post("/api/tasks/:id/reopen", needPerson, (req, res) => res.json({ ok: true, task: S.reopen(req.v, Number(req.params.id)) }));

// TD2-3 saved checklists, TD2-5 per-person settings, TD2-6 family goal
app.get("/api/templates", needPerson, (req, res) => res.json({ templates: S.templates() }));
app.post("/api/templates", needPerson, (req, res) => res.status(201).json({ templates: S.addTemplate(req.v, req.body || {}) }));
app.delete("/api/templates/:id", needPerson, (req, res) => res.json({ templates: S.removeTemplate(req.v, Number(req.params.id)) }));
app.get("/api/settings", needPerson, (req, res) => res.json({ people: S.allSettings(req.v) }));
app.put("/api/settings/:email", needPerson, (req, res) => res.json(S.setSettings(req.v, req.params.email, req.body || {})));
app.get("/api/goal", needPerson, (req, res) => res.json({ goal: S.goalFor(req.v) }));
app.put("/api/goal", needPerson, (req, res) => res.json({ goal: S.setGoal(req.v, req.body || {}) }));

// What changed since a date (the assistant's whats_new): the viewer's own visible tasks' activity, newest first, at most 40.
app.get("/api/changes", (req, res) => {
  const since = String(req.query.since || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) return res.status(400).json({ error: "since must be YYYY-MM-DD" });
  if (!req.v) return res.json({ since, changes: [] });
  const rows = db.prepare(`SELECT a.at, a.who, a.kind, a.text, t.title, t.assignee, t.created_by, t.done_at, t.done_by FROM activity a JOIN tasks t ON t.id=a.task_id
    WHERE a.kind IN ('created','assigned','done','note','skipped','reopened') AND substr(a.at,1,10) >= ? AND t.deleted_at IS NULL ORDER BY a.id DESC LIMIT 200`).all(since);
  const P = require("./perms");
  const sentence = { created: (r) => `New task: ${r.title}`, assigned: (r) => `${r.text}: ${r.title}`, done: (r) => `${S.nameOf(r.who)} finished ${r.title}`,
    note: (r) => `${S.nameOf(r.who)} added a note to ${r.title}`, skipped: (r) => `${S.nameOf(r.who)} skipped ${r.title}`, reopened: (r) => `${S.nameOf(r.who)} reopened ${r.title}` };
  res.json({ since, changes: rows.filter((r) => P.can(req.v, "view", r) && !(r.kind === "created" && !r.who)).slice(0, 40)
    .map((r) => ({ at: r.at.slice(0, 16), what: sentence[r.kind](r), who: r.who ? S.nameOf(r.who) : null })) });
});

// ---- Today (hub item contract). The viewer's OWN tasks, overdue and the next 7 days; no-date tasks stay in the app.
app.get("/api/today", (req, res) => {
  const days = Math.max(7, Math.min(62, Number(req.query.days) || 7));   // the hub Agenda asks further ahead (HB-6); Today asks for the default 7
  const t = T.today();
  const items = [];
  const v = req.v;
  if (v) {
    const horizon = T.addDays(t, days);
    const mine = S.list(v, { scope: "mine" }).filter((x) => x.due_date && x.due_date <= horizon);
    for (const x of mine) {
      const bits = [];
      if (x.due_time) bits.push(require("../public/parse").fmtTime(x.due_time));
      if (x.created_by !== v.email) bits.push(`from ${x.created_by_name}`);
      if (x.checklist_total) bits.push(`${x.checklist_done} of ${x.checklist_total}`);
      if (x.repeat_text) bits.push(x.repeat_text.toLowerCase());
      if (v.adult && x.last_note) bits.push(`${x.last_note.who}: ${x.last_note.text}`);
      const late = x.due_date < t;
      items.push({
        id: `task-${x.id}`, title: (x.important ? "⭐ " : "") + x.title, detail: bits.join(" · "), due: x.due_date,
        tone: late ? "bad" : x.important ? "warn" : "", link: `#task=${x.id}`,
        actions: x.can.complete ? [{ label: "Done", method: "POST", path: `api/tasks/${x.id}/done`, undo: { method: "POST", path: `api/tasks/${x.id}/reopen` } }] : [],
      });
    }
    if (v.adult) {
      for (const q of S.pendingRequests()) {
        items.push({ id: `timereq-${q.id}`, title: `${S.nameOf(q.requested_by)} asks for more time: ${q.title}`,
          detail: `until ${q.new_date}${q.new_time ? " " + require("../public/parse").fmtTime(q.new_time) : ""}${q.note ? " · " + q.note : ""}`, due: t, tone: "warn", link: `#task=${q.task_id}` });
      }
      const fam = S.familySummary(t);
      if (fam.length) {
        const part = (k) => `${k.name} ${k.overdue ? `${k.overdue} overdue` : k.open ? `${k.open} to do` : "all done"}`;
        items.push({ id: "kids", title: `Kids' tasks: ${fam.map(part).join(" · ")}`, detail: "", due: t, tone: fam.some((k) => k.overdue) ? "warn" : "good", link: "#family" });
      }
    }
  }
  res.json({ today: t, items });
});

app.use("/api", (req, res) => res.status(404).json({ error: "no such endpoint" }));
app.use((err, req, res, next) => {
  if (!(err instanceof S.HttpError)) console.error(err);
  res.status(err.status || 500).json({ error: err.message || "server error" });
});

if (require.main === module) {
  require("./backup").schedule();
  let busy = false;
  const run = async () => {
    if (busy) return;
    busy = true;
    try { await Sch.tick({ send: app.locals.send }); } catch (e) { console.error("tick:", e.message); } finally { busy = false; }
  };
  setTimeout(run, 5000);
  setInterval(run, 60000);
  app.listen(PORT, HOST, (err) => { if (err) throw err; console.log(`To-do on http://${HOST}:${PORT}`); });
}

module.exports = { app };
