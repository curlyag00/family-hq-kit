/*
 * server.js - Chores. Scaffolded 2026-10-30 by C:\Apps\scripts\new-app.ps1 (roadmap B.1 phase 4), built out the same day (I.7).
 *
 * 127.0.0.1 only; reached through the family hub (apps.family.example/chores/). Follows C:\Apps\shared\STYLE.md:
 * relative URLs in the page, /_shared mounted before anything else, static files from an allowlist (public\ only,
 * never the app folder), text assets sent `private, no-cache`.
 *
 * Who may do what comes from C:\Apps\access\people.json (via the viewer's Access email): kids take / pass / finish chores
 * and see their OWN money; adults (Alex + Sam) run the admin side. Nobody not listed there gets anything.
 */
const path = require("path");
const express = require("express");
const { db, migrate } = require("./db");
const { today, localDate, nextSunday, daysBetween } = require("./time");
const S = require("./store");
const N = require("./notify");
const K = require("./kidloop");
const P = require("./pause");
// A cheer's text reads the streak and goal inside markDone's transaction (same connection, so it sees the job just finished).
S.setHook((ev) => (ev.kind === "cheer" ? N.cheer(S.PEOPLE, ev.kid, K.cheerText(ev.kid, ev.chore), `chores-done-${ev.job}`) : N.onEvent(S.PEOPLE, ev)));

const PORT = Number(process.env.PORT || 7802);
const HOST = process.env.HOST || "127.0.0.1";

const applied = migrate();
if (applied.length) console.log("migrations applied:", applied.join(", "));

const app = express();
// CR.1 step 3 (2026-12-14): the signed viewer in report mode (access/viewer.js; counts in data/viewer-report.json, Tech row "Signed viewer").
app.use(require("../../access/viewer").forApp("chores", require("./db").DATA_DIR));
app.use((req, res, next) => { if (req.body === undefined) req.body = {}; next(); });   // Express 5 leaves req.body undefined when nothing is parsed; 4 gave {}
app.disable("x-powered-by");
app.use(express.json({ limit: "100kb" }));
// The service worker is generated (family-core/sw.js): the cache name is a hash of public\, so a changed file always refreshes clients.
// Mounted before the static files. Old chores-v2 caches are deleted by the worker's activate step.
const PUBLIC = path.join(__dirname, "..", "public");
app.get("/sw.js", require("../../family-core/sw").handler({ publicDir: PUBLIC, name: "chores",
  shell: ["./", "index.html", "styles.css", "app.js", "viz.js", "icon.svg", "manifest.webmanifest", "_shared/family.css", "_shared/nav.js"] }));
// Family design system at _shared/ (mounted FIRST) and public\ only (never the app folder: it holds .env, the database and the source),
// no-cache. family-core/static.js; SHARED_DIR overrides the shared folder (tests set it).
require("../../family-core/static").mount(app, express, { root: path.join(__dirname, "..") });

// The person asking, from Cloudflare Access (the hub passes the header through), looked up in people.json.
app.use((req, res, next) => {
  req.v = S.viewer(req.get("Cf-Access-Authenticated-User-Email"));
  next();
});
// Winter-break mode: trips are read from Trips (cached, fails soft) before any /api answer that looks at pauses.
app.use("/api", (req, res, next) => { P.refresh().then(() => next(), () => next()); });
const needPerson = (req, res, next) => (req.v ? next() : res.status(403).json({ error: "Sign in with your family account to use Chores." }));
const needKid = (req, res, next) => (req.v && req.v.kid ? next() : res.status(403).json({ error: "Only the kids take chores. Parents run them from the Admin tabs." }));
const needAdult = (req, res, next) => (req.v && req.v.adult ? next() : res.status(403).json({ error: "Only Alex and Sam can do that." }));

app.get("/healthz", (req, res) => res.json({ ok: true }));
// The tools the household assistant (C:\Apps\Assistant) may use here: a static manifest. Reads only for now (a write tool
// must declare its undo: see C:\Apps\Assistant\CLAUDE.md "Adding an app's tools").
app.get("/api/agent", (req, res) => res.sendFile(path.join(__dirname, "..", "agent.json")));

// "Your 2026" on Family HQ (2026-12-10, Hub/src/year.js): { cards, family }. A kid's own chores done, best run of days, favourite chore;
// family = chores done by all the kids. Names and counts only: NO pay (never money in the year review). Adults have no own cards.
function yearOf(y, kid) {
  const rows = db.prepare(`SELECT j.claimed_by AS kid, j.done_at, c.name AS chore FROM jobs j LEFT JOIN chores c ON c.id = j.chore_id
    WHERE j.state IN ('done','approved','paid') AND j.done_at IS NOT NULL AND j.done_at >= ? AND j.done_at < ?`).all(`${y - 1}-12-31`, `${y + 1}-01-02`)
    .map((r) => ({ ...r, day: localDate(r.done_at) })).filter((r) => r.day.startsWith(String(y)) && (!kid || r.kid === kid));
  return rows;
}
function bestRun(days) {
  const s = [...new Set(days)].sort();
  let best = 0, run = 0, prev = null;
  for (const d of s) { run = prev && daysBetween(prev, d) === 1 ? run + 1 : 1; best = Math.max(best, run); prev = d; }
  return best;
}
app.get("/api/year", (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!req.v) return res.status(401).json({ error: "Sign in first." });
  const y = Number(req.query.y || today().slice(0, 4));
  if (!Number.isInteger(y) || y < 2000 || y > 2100) return res.status(400).json({ error: "y must look like 2026" });
  const cards = [];
  if (req.v.kid) {
    const mine = yearOf(y, req.v.name);
    if (mine.length) {
      const days = mine.map((r) => r.day);
      cards.push({ big: mine.length.toLocaleString("en-US"), small: `chores done on ${new Set(days).size} day${new Set(days).size === 1 ? "" : "s"}` });
      const run = bestRun(days);
      if (run > 1) cards.push({ big: `${run} days`, small: "your longest run of days in a row with a chore done" });
      const fav = Object.entries(mine.reduce((m, r) => ((m[r.chore || "?"] = (m[r.chore || "?"] || 0) + 1), m), {})).sort((a, b) => b[1] - a[1])[0];
      if (fav && fav[0] !== "?") cards.push({ big: fav[0], small: `the chore you did most: ${fav[1]} time${fav[1] === 1 ? "" : "s"}` });
    }
  }
  const all = yearOf(y, null);
  const family = all.length ? [{ big: all.length.toLocaleString("en-US"), small: "chores done by the kids" }] : [];
  res.json({ year: y, cards, family });
});

// "The casino, priced in chores" (Games, 2026-12-13): each kid's most-done PRICED chore (active, price above 0) and the two mows, so Games
// can say "$12.40 = about 1 front-lawn mow". Read-only; answers ONLY the X-Feed-Token in data\games-feed-token.txt (made on first start,
// NT SERVICE\Games reads it: scripts\nightly-fix\grants.json), never a person through the hub. Names, chore names and prices only.
const GAMES_TOKEN_FILE = process.env.GAMES_FEED_TOKEN_FILE || path.join(require("./db").DATA_DIR, "games-feed-token.txt");
try { require("fs").writeFileSync(GAMES_TOKEN_FILE, require("crypto").randomBytes(32).toString("base64url"), { flag: "wx" }); } catch { /* already there */ }
function gamesTokenOk(req) {
  const got = String(req.get("X-Feed-Token") || "");
  let want = "";
  try { want = require("fs").readFileSync(GAMES_TOKEN_FILE, "utf8").trim(); } catch { return false; }
  if (want.length < 24 || got.length !== want.length) return false;
  return require("crypto").timingSafeEqual(Buffer.from(got), Buffer.from(want));
}
function choreUnits() {
  const price = (name) => { const r = db.prepare("SELECT pay_cents FROM chores WHERE name=? COLLATE NOCASE AND active=1 AND pay_cents>0").get(name); return r ? r.pay_cents : null; };
  const rows = db.prepare(`SELECT j.claimed_by AS kid, c.name AS chore, c.pay_cents AS cents, COUNT(*) AS n FROM jobs j JOIN chores c ON c.id=j.chore_id
    WHERE j.state IN ('done','approved','paid') AND j.claimed_by IS NOT NULL AND c.active=1 AND c.pay_cents>0
    GROUP BY j.claimed_by, c.id ORDER BY j.claimed_by, n DESC, c.pay_cents DESC, c.name COLLATE NOCASE`).all();
  const kids = [];
  for (const r of rows) if (!kids.some((k) => k.name === r.kid)) kids.push({ name: r.kid, chore: r.chore, cents: r.cents });
  return { kids, yard: { front: price("Mow front"), back: price("Mow back") } };
}
app.get("/api/feed/chore-units", (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!gamesTokenOk(req)) return res.status(401).json({ error: "This is for the Games app only." });
  res.json(choreUnits());
});

const openJobs = () => db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE state='open'").get().n;
// Cheap, no login: the hub's home tile reads this (see the `summary` entry in Hub\src\apps.js). Counts only, no names or money.
app.get("/api/summary", (req, res) => {
  S.autoOpen();
  const open = openJobs();
  const waiting = db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE state='done'").get().n;
  res.json({ open, waiting, count: open, latest: open ? null : "Nothing up for grabs." });
});

// ---- who am I
// Hub search: chore names (every family member sees the board). No money, no kids' names.
app.get("/api/search", (req, res) => {
  const q = String(req.query.q || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 60);
  if (q.length < 2 || !req.v) return res.json({ results: [] });
  const like = "%" + q.replace(/[\\%_]/g, "\\$&") + "%";
  const rows = db.prepare("SELECT name FROM chores WHERE active=1 AND name LIKE ? ESCAPE '\\' ORDER BY name COLLATE NOCASE LIMIT 8").all(like);
  res.json({ results: rows.map((r) => ({ kind: "Chore", title: String(r.name).slice(0, 90), detail: "", link: "#board" })) });
});

app.get("/api/me", (req, res) => res.json(req.v ? { name: req.v.name, kid: req.v.kid, adult: req.v.adult } : { name: null, kid: false, adult: false }));

// ---- the board: every job that is still live, as THIS viewer should see it
function jobView(j, v) {
  const out = {
    id: j.id, chore_id: j.chore_id, name: j.chore, pay_cents: j.pay_cents, state: j.state,
    posted_on: localDate(j.posted_at), due: j.due || null, claimed_by: j.claimed_by || null,
  };
  const kidList = S.kids();
  if (j.state === "open") {
    const passes = db.prepare("SELECT DISTINCT kid FROM events WHERE job_id=? AND kind='pass'").all(j.id).map((r) => r.kid);
    const status = (k) => {
      if (passes.includes(k)) return { kid: k, status: "passed", waiting_on: [] };
      const w = S.waitingOn(j.chore_id, k);
      return { kid: k, status: w.length ? "locked" : "can_take", waiting_on: w };
    };
    if (v.kid) {
      const me = status(v.name);
      out.you = me.status;
      out.waiting_on = me.waiting_on;
    }
    if (v.adult) {
      out.kids = kidList.map(status);
      out.everyone_passed = kidList.length > 0 && kidList.every((k) => passes.includes(k));
    }
  } else if (v.kid) {
    out.you = j.claimed_by === v.name ? (j.state === "claimed" ? "holding" : "waiting_approval") : "taken";
  }
  return out;
}

function board(v) {
  S.autoOpen();
  const jobs = db.prepare("SELECT j.*, c.name AS chore FROM jobs j JOIN chores c ON c.id=j.chore_id WHERE j.state IN ('open','claimed','done') ORDER BY j.posted_at, j.id").all();
  const bal = S.balances();
  const res = { today: today(), me: { name: v.name, kid: v.kid, adult: v.adult }, jobs: jobs.map((j) => jobView(j, v)) };
  // CH-5: payday count-up, and a rotation ring per live chore. NAMES ONLY: no money for anyone, so the same list is safe for every viewer.
  res.payday = { date: nextSunday(), days: daysBetween(today(), nextSunday()) };
  res.away = { kids: S.kids(), list: S.awayList() };
  res.breaks = P.list();
  res.pause = v.kid ? P.nowFor(v.name) : null;
  if (v.adult) res.paused = S.kids().map((k) => ({ kid: k, pause: P.nowFor(k) })).filter((x) => x.pause);
  res.rotation = db.prepare("SELECT id, name FROM chores WHERE active=1 ORDER BY name").all().map((c) => ({
    chore_id: c.id, name: c.name,
    kids: S.kids().map((k) => ({ kid: k, state: S.waitingOn(c.id, k).length ? "waits" : "turn" })),
  }));
  if (v.kid) res.balance = bal[v.name] || null;
  if (v.adult) res.balances = Object.values(bal);
  return res;
}
app.get("/api/board", needPerson, (req, res) => res.json(board(req.v)));

// CH2-6 family target + badges (a kid: the total, their own count and badges only), CH2-7 fairness (parents only: money and passes per kid)
const F = require("./family");
app.get("/api/family", needPerson, (req, res) => { res.set("Cache-Control", "no-store"); res.json(F.familyFor(req.v)); });
app.put("/api/family-target", needAdult, (req, res) => res.json({ target: F.setTarget(req.v.name, req.body || {}) }));
app.get("/api/fairness", needAdult, (req, res) => { res.set("Cache-Control", "no-store"); res.json(F.fairness(req.query.months)); });

// Kids loop (CH-2, 2026-12-02): earnings, streak and savings goal. A kid gets only their own; parents get every kid read-only; nobody else
// (extended family, strangers) gets past needPerson. Only the kid sets, changes or deletes their goal.
app.get("/api/kids-loop", needPerson, (req, res) => { res.set("Cache-Control", "no-store"); res.json(K.loopFor(req.v)); });
const kidGoal = (req, res, next) => (req.v && req.v.kid ? next() : res.status(403).json({ error: "Each kid sets their own goal." }));
app.put("/api/goal", kidGoal, (req, res) => res.json({ goal: K.setGoal(req.v.name, req.body || {}) }));
app.delete("/api/goal", kidGoal, (req, res) => res.json({ goal: K.deleteGoal(req.v.name) }));

// Winter break (2026-12-09): a parent sets break dates; everyone can read them. A kid is also paused for the dates of a Trips trip they are on.
app.get("/api/breaks", needPerson, (req, res) => res.json({ breaks: P.list(), pause: req.v.kid ? P.nowFor(req.v.name) : null }));
app.post("/api/breaks", needAdult, (req, res) => res.status(201).json({ id: P.add(req.v.name, req.body || {}) }));
app.delete("/api/breaks/:id", needAdult, (req, res) => { P.remove(req.v.name, Number(req.params.id)); ok(res); });

// A kid's recent finished work, newest first. Adults pass ?kid= to look at one kid.
app.get("/api/history", needPerson, (req, res) => {
  const kid = req.v.kid ? req.v.name : String(req.query.kid || "");
  if (!kid) return res.status(400).json({ error: "kid is required" });
  const rows = db.prepare(`SELECT j.id, c.name, j.pay_cents, j.state, j.done_at, j.payout_id FROM jobs j JOIN chores c ON c.id=j.chore_id
    WHERE j.claimed_by=? AND j.state IN ('done','approved','paid') ORDER BY j.done_at DESC, j.id DESC LIMIT 60`).all(kid);
  res.json({ kid, jobs: rows.map((r) => ({ id: r.id, name: r.name, pay_cents: r.pay_cents, state: r.state, on: localDate(r.done_at) })) });
});

// ---- kid actions
const jobId = (req) => Number(req.params.id);
const ok = (res, extra = {}) => res.json({ ok: true, ...extra });
app.post("/api/jobs/:id/take", needKid, (req, res) => { S.take(jobId(req), req.v.name); ok(res); });
app.post("/api/jobs/:id/pass", needKid, (req, res) => { S.pass(jobId(req), req.v.name); ok(res); });
app.post("/api/jobs/:id/release", needKid, (req, res) => { S.release(jobId(req), req.v.name); ok(res); });
app.post("/api/jobs/:id/done", needKid, (req, res) => { S.markDone(jobId(req), req.v.name); ok(res); });
app.post("/api/jobs/:id/undo", needKid, (req, res) => { S.undoDone(jobId(req), req.v.name); ok(res); });
// CH2-4 (Alex): only a parent can mark a kid away, except the kid themself. Names and dates only, no money.
const awayOk = (req, res, next) => (req.v && (req.v.adult || (req.v.kid && req.v.name === req.params.kid)) ? next() : res.status(403).json({ error: "Only a parent, or the kid themself, can change that." }));
app.put("/api/away/:kid", awayOk, (req, res) => { S.setAway(req.params.kid, (req.body || {}).until, req.v.name); ok(res); });
app.delete("/api/away/:kid", awayOk, (req, res) => { S.clearAway(req.params.kid, req.v.name); ok(res); });
app.post("/api/jobs/:id/complete", needAdult, (req, res) => { S.completeFor(jobId(req), req.v.name, (req.body || {}).pay_cents); ok(res); });

// ---- adult actions
app.get("/api/chores", needAdult, (req, res) => {
  const rows = db.prepare("SELECT * FROM chores ORDER BY active DESC, name COLLATE NOCASE").all();
  const live = db.prepare("SELECT chore_id, COUNT(*) AS n FROM jobs WHERE state IN ('open','claimed','done') GROUP BY chore_id").all();
  const liveBy = Object.fromEntries(live.map((r) => [r.chore_id, r.n]));
  res.json({ chores: rows.map((c) => ({ ...c, auto_approve: !!c.auto_approve, active: !!c.active, live: liveBy[c.id] || 0 })) });
});
app.post("/api/chores", needAdult, (req, res) => { res.status(201).json({ id: S.addChore(req.v.name, req.body || {}) }); });
app.put("/api/chores/:id", needAdult, (req, res) => { S.updateChore(req.v.name, Number(req.params.id), req.body || {}); ok(res); });
app.post("/api/chores/:id/post", needAdult, (req, res) => { res.status(201).json({ id: S.postJob(req.v.name, Number(req.params.id), (req.body || {}).due) }); });

app.post("/api/jobs/:id/approve", needAdult, (req, res) => { S.approve(jobId(req), req.v.name, (req.body || {}).pay_cents); ok(res); });
app.post("/api/jobs/:id/reject", needAdult, (req, res) => { S.reject(jobId(req), req.v.name, (req.body || {}).note); ok(res); });
app.post("/api/jobs/:id/cancel", needAdult, (req, res) => { S.cancel(jobId(req), req.v.name); ok(res); });
app.post("/api/jobs/:id/pass-for", needAdult, (req, res) => { S.pass(jobId(req), String((req.body || {}).kid || ""), req.v.name); ok(res); });

app.get("/api/payroll", needAdult, (req, res) => {
  const jobs = db.prepare(`SELECT j.id, j.claimed_by AS kid, c.name, j.pay_cents, j.done_at FROM jobs j JOIN chores c ON c.id=j.chore_id
    WHERE j.state='approved' ORDER BY j.done_at`).all();
  const recent = db.prepare("SELECT * FROM payouts ORDER BY id DESC LIMIT 12").all();
  res.json({ payday: nextSunday(), balances: Object.values(S.balances()),
    jobs: jobs.map((r) => ({ ...r, on: localDate(r.done_at) })),
    payouts: recent.map((p) => ({ ...p, on: localDate(p.paid_at) })) });
});
app.post("/api/payouts", needAdult, (req, res) => { res.status(201).json(S.payout(String((req.body || {}).kid || ""), req.v.name, (req.body || {}).note, (req.body || {}).expect_cents)); });

// What changed since a date: the household assistant's whats_new tool reads this (roadmap B.1 phase 5). Newest first, at most
// 40: { at:"YYYY-MM-DDTHH:MM", what:"a plain sentence", who }. Money amounts only appear for adults.
const SENTENCE = {
  posted: (e, n) => `${n} was put up`,
  taken: (e, n) => `${e.kid} took ${n}`,
  pass: (e, n) => (e.actor && e.actor !== e.kid ? `${e.actor} passed on ${n} for ${e.kid}` : `${e.kid} passed on ${n}`),
  break_set: (e) => `Chore break set: ${e.note}`,
  break_cleared: (e) => `Chore break ended: ${e.note}`,
  away: (e) => `${e.kid} is away until ${e.note}`,
  back: (e) => `${e.kid} is back`,
  released: (e, n) => `${e.kid} gave back ${n}`,
  done: (e, n) => `${e.kid} finished ${n}`,
  approved: (e, n, money) => `${e.kid}'s ${n} was approved${money && e.note ? ` (${e.note})` : ""}`,
  rejected: (e, n) => `${e.kid}'s ${n} was sent back`,
  cancelled: (e, n) => `${n} was cancelled`,
  paid: (e, n, money) => `${e.kid} was paid${money && e.note ? ` ${e.note}` : ""}`,
  chore_added: (e) => `New chore: ${e.note}`,
  goal_set: (e, n, money) => (money ? `${e.kid} set a savings goal: ${e.note}` : null),
  goal_deleted: () => null,
  price_changed: (e, n, money) => (money ? `Price changed. ${e.note}` : "A chore's price changed"),
};
app.get("/api/changes", (req, res) => {
  const since = String(req.query.since || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) return res.status(400).json({ error: "since must be YYYY-MM-DD" });
  const money = !!(req.v && req.v.adult);
  const rows = db.prepare(`SELECT e.*, c.name AS chore FROM events e LEFT JOIN chores c ON c.id=e.chore_id
    WHERE substr(e.at, 1, 10) >= ? ORDER BY e.id DESC LIMIT 40`).all(since);
  res.json({ since, changes: rows.filter((e) => SENTENCE[e.kind]).map((e) => ({
    at: e.at.slice(0, 16), what: SENTENCE[e.kind](e, e.chore || "a chore", money), who: e.actor || e.kid || null })).filter((x) => x.what) });
});

// The Today page (roadmap P.2): things that need doing, soonest first, for the viewer who asked (the hub forwards their email).
// Kids: jobs they can take, and the one they are holding. Adults: work waiting for approval, and payday.
app.get("/api/today", (req, res) => {
  const t = today();
  const items = [];
  const v = req.v;
  if (v) {
    S.autoOpen();
    const b = board(v);
    if (v.kid) {
      for (const j of b.jobs) {
        if (j.you === "holding") items.push({ id: `hold-${j.id}`, title: `Do: ${j.name}`, detail: `${S.money(j.pay_cents)} when it's done and approved`, due: j.due || t, tone: j.due && j.due < t && !P.pausedOn(v.name, t) ? "bad" : "warn", link: "#board" });
        else if (j.you === "can_take") items.push({ id: `offer-${j.id}`, title: `${j.name} is up for grabs`, detail: `${S.money(j.pay_cents)}. Take it or pass`, due: j.due || t, tone: "good", link: "#board" });
      }
    }
    if (v.adult) {
      const waiting = b.jobs.filter((j) => j.state === "done");
      if (waiting.length) items.push({ id: "approve", title: `${waiting.length} chore${waiting.length > 1 ? "s" : ""} waiting for your OK`, detail: waiting.map((j) => `${j.claimed_by}: ${j.name}`).join(", "), due: t, tone: "warn", link: "#approve" });
      const owed = b.balances.filter((x) => x.owed_cents > 0);
      if (owed.length) {
        const total = owed.reduce((s, x) => s + x.owed_cents, 0);
        const oldest = db.prepare("SELECT MIN(done_at) AS d FROM jobs WHERE state='approved'").get().d;
        const late = oldest && (Date.parse(t) - Date.parse(localDate(oldest))) / 86400000 >= 7;
        items.push({ id: "payday", title: `Payday: ${S.money(total)} owed`, detail: owed.map((x) => `${x.kid} ${S.money(x.owed_cents)}`).join(", "), due: late ? t : nextSunday(t), tone: late ? "bad" : "", link: "#pay" });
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
  setInterval(() => N.nudgeTick(db, S.PEOPLE).catch(() => {}), 60 * 60 * 1000).unref();
  app.listen(PORT, HOST, (err) => { if (err) throw err; console.log(`Chores on http://${HOST}:${PORT}`); });
}

module.exports = { app, N };
