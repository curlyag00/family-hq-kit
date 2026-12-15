/*
 * store.js - the chores and the rotation rule. All the logic lives here so the tests can drive it without HTTP.
 *
 * THE ROTATION (Alex, 2026-10-30): once a kid has done a chore, they cannot take it again until every OTHER kid has either
 * passed on it or done it since. Other kids get first right of refusal and may decline a paid chore. If every kid declines,
 * nobody is paid and the job simply stays open. There is no deadline: an offer waits until a kid acts. One rotation per chore.
 */
const path = require("path");
const { db } = require("./db");
const { today, localDate } = require("./time");

const PEOPLE = require(process.env.PEOPLE_MODULE || path.join(__dirname, "..", "..", "access", "people"));

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new HttpError(status, message); };

const nowIso = () => new Date().toISOString();
// Phone pushes (CH-1): server.js sets this to notify.onEvent. Never throws into a chore action.
let hook = () => {};
const setHook = (fn) => { hook = fn || (() => {}); };
const fire = (ev) => { try { Promise.resolve(hook(ev)).catch(() => {}); } catch { /* best effort */ } };
const DONE_STATES = "('done','approved','paid')";
const MAX_PAY = 100000;

// ---- people
const kids = () => PEOPLE.people().filter((p) => p.kid).map((p) => p.name);
function viewer(email) {
  const p = PEOPLE.find(email);
  return p ? { name: p.name, kid: p.kid, adult: p.adult, level: p.level } : null;
}

// ---- the event log
function log(kind, { chore_id = null, job_id = null, kid = null, actor = null, note = null } = {}) {
  return db.prepare("INSERT INTO events (at, kind, chore_id, job_id, kid, actor, note) VALUES (?,?,?,?,?,?,?)")
    .run(nowIso(), kind, chore_id, job_id, kid, actor, note).lastInsertRowid;
}

// ---- the rule
// Names of the other kids who have not yet passed on (or done) this chore since `kid` last did it. Empty = `kid` may take it.
function waitingOn(chore_id, kid) {
  const away = awaySet();
  const last = db.prepare(`SELECT MAX(done_seq) AS s FROM jobs WHERE chore_id=? AND claimed_by=? AND state IN ${DONE_STATES}`).get(chore_id, kid).s;
  if (last == null) return [];
  const passed = db.prepare("SELECT 1 FROM events WHERE chore_id=? AND kid=? AND kind IN ('pass','released') AND id>? LIMIT 1");
  const did = db.prepare(`SELECT 1 FROM jobs WHERE chore_id=? AND claimed_by=? AND state IN ${DONE_STATES} AND done_seq>? LIMIT 1`);
  return kids().filter((j) => j !== kid && !away.has(j) && !passed.get(chore_id, j, last) && !did.get(chore_id, j, last));
}

// CH2-4: kids who are away today count as having passed on everything (Alex: only a parent, or the kid themself, may set this).
function awaySet(on = today()) {
  return new Set(db.prepare("SELECT kid FROM away WHERE until>=?").all(on).map((r) => r.kid));
}
function awayList(on = today()) {
  return db.prepare("SELECT kid, until FROM away WHERE until>=? ORDER BY kid").all(on);
}
function setAway(kid, until, actor) {
  if (!kids().includes(kid)) fail(400, "That is not one of the kids.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(until || ""))) fail(400, "Pick the last day they are away.");
  const t = today();
  if (until < t) fail(400, "That date has already passed.");
  if ((Date.parse(until + "T00:00:00Z") - Date.parse(t + "T00:00:00Z")) / 86400000 > 120) fail(400, "That is more than 4 months away. Pick a nearer date.");
  db.prepare("INSERT INTO away (kid, until, set_by, set_at) VALUES (?,?,?,?) ON CONFLICT(kid) DO UPDATE SET until=excluded.until, set_by=excluded.set_by, set_at=excluded.set_at").run(kid, until, actor, nowIso());
  log("away", { kid, actor, note: until });
}
function clearAway(kid, actor) {
  if (!kids().includes(kid)) fail(400, "That is not one of the kids.");
  if (db.prepare("DELETE FROM away WHERE kid=?").run(kid).changes) log("back", { kid, actor });
}

const getJob = (id) => db.prepare("SELECT j.*, c.name AS chore, c.auto_approve FROM jobs j JOIN chores c ON c.id=j.chore_id WHERE j.id=?").get(id);

// ---- adult actions: chores
function cleanName(v) {
  const name = String(v == null ? "" : v).trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 40) fail(400, "Give the chore a name of 2 to 40 characters.");
  return name;
}
function cleanPay(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > MAX_PAY) fail(400, "Pay must be between $0 and $1,000.");
  return n;
}
function cleanRepeat(v) {
  if (v == null || v === "") return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 365) fail(400, "Repeat must be a whole number of days from 1 to 365, or blank.");
  return n;
}

function addChore(actor, { name, pay_cents, repeat_days, auto_approve }) {
  const n = cleanName(name), pay = cleanPay(pay_cents == null ? 0 : pay_cents);
  if (db.prepare("SELECT 1 FROM chores WHERE name=?").get(n)) fail(409, "There is already a chore with that name.");
  const id = db.prepare("INSERT INTO chores (name, pay_cents, repeat_days, auto_approve, active) VALUES (?,?,?,?,?)")
    .run(n, pay, cleanRepeat(repeat_days), auto_approve ? 1 : 0, pay > 0 ? 1 : 0).lastInsertRowid;
  log("chore_added", { chore_id: id, actor, note: n });
  return id;
}

function updateChore(actor, id, body) {
  const c = db.prepare("SELECT * FROM chores WHERE id=?").get(id);
  if (!c) fail(404, "No such chore.");
  const next = {
    name: "name" in body ? cleanName(body.name) : c.name,
    pay_cents: "pay_cents" in body ? cleanPay(body.pay_cents) : c.pay_cents,
    repeat_days: "repeat_days" in body ? cleanRepeat(body.repeat_days) : c.repeat_days,
    auto_approve: "auto_approve" in body ? (body.auto_approve ? 1 : 0) : c.auto_approve,
    active: "active" in body ? (body.active ? 1 : 0) : c.active,
  };
  if (next.active && next.pay_cents <= 0) fail(400, "Set a price before turning this chore on.");
  const clash = db.prepare("SELECT 1 FROM chores WHERE name=? AND id<>?").get(next.name, id);
  if (clash) fail(409, "There is already a chore with that name.");
  db.transaction(() => {
    db.prepare("UPDATE chores SET name=?, pay_cents=?, repeat_days=?, auto_approve=?, active=? WHERE id=?")
      .run(next.name, next.pay_cents, next.repeat_days, next.auto_approve, next.active, id);
    // A new price applies to jobs nobody has taken yet; work already taken keeps the price it was taken at.
    if (next.pay_cents !== c.pay_cents) {
      db.prepare("UPDATE jobs SET pay_cents=? WHERE chore_id=? AND state='open'").run(next.pay_cents, id);
      log("price_changed", { chore_id: id, actor, note: `${next.name}: ${money(c.pay_cents)} to ${money(next.pay_cents)}` });
    }
    // Switching a chore off withdraws jobs nobody has taken.
    if (c.active && !next.active) {
      for (const j of db.prepare("SELECT id FROM jobs WHERE chore_id=? AND state='open'").all(id)) {
        db.prepare("UPDATE jobs SET state='cancelled' WHERE id=?").run(j.id);
        log("cancelled", { chore_id: id, job_id: j.id, actor, note: "chore switched off" });
      }
    }
  })();
}

function money(cents) {
  const c = Number(cents) || 0;
  return `$${(c / 100).toFixed(c % 100 === 0 ? 0 : 2)}`;
}

// ---- putting a job up
function postJob(actor, chore_id, due) {
  const c = db.prepare("SELECT * FROM chores WHERE id=?").get(chore_id);
  if (!c) fail(404, "No such chore.");
  if (!c.active) fail(400, "That chore is switched off. Set a price and turn it on first.");
  if (due != null && due !== "" && !/^\d{4}-\d{2}-\d{2}$/.test(String(due))) fail(400, "The due date must be YYYY-MM-DD.");
  const id = db.prepare("INSERT INTO jobs (chore_id, state, pay_cents, posted_at, due) VALUES (?, 'open', ?, ?, ?)")
    .run(chore_id, c.pay_cents, nowIso(), due || null).lastInsertRowid;
  log("posted", { chore_id, job_id: id, actor });
  fire({ kind: "posted", job: id, chore: c.name, money: money(c.pay_cents), kids: kids() });
  return id;
}

// Repeating chores put themselves up again once their interval has passed, if the last one is no longer waiting on anybody.
function autoOpen(on = today()) {
  const opened = [];
  for (const c of db.prepare("SELECT * FROM chores WHERE active=1 AND repeat_days IS NOT NULL").all()) {
    const busy = db.prepare("SELECT 1 FROM jobs WHERE chore_id=? AND state IN ('open','claimed')").get(c.id);
    if (busy) continue;
    const last = db.prepare("SELECT MAX(posted_at) AS p FROM jobs WHERE chore_id=?").get(c.id).p;
    if (last) {
      const age = (Date.parse(on + "T00:00:00Z") - Date.parse(localDate(last) + "T00:00:00Z")) / 86400000;
      if (age < c.repeat_days) continue;
    }
    opened.push(postJob("auto", c.id, null));
  }
  return opened;
}

// ---- kid actions
function take(job_id, kid) {
  return db.transaction(() => {
    const j = getJob(job_id);
    if (!j) fail(404, "No such job.");
    if (j.state !== "open") fail(409, "Someone already took that one.");
    if (db.prepare("SELECT 1 FROM jobs WHERE chore_id=? AND claimed_by=? AND state='claimed'").get(j.chore_id, kid)) {
      fail(409, "Finish the one you have first.");
    }
    const wait = waitingOn(j.chore_id, kid);
    if (wait.length) fail(403, `Not yet. ${wait.join(" and ")} ${wait.length > 1 ? "get" : "gets"} first say on ${j.chore}.`);
    const n = db.prepare("UPDATE jobs SET state='claimed', claimed_by=?, claimed_at=? WHERE id=? AND state='open'").run(kid, nowIso(), job_id).changes;
    if (!n) fail(409, "Someone already took that one.");
    log("taken", { chore_id: j.chore_id, job_id, kid, actor: kid });
  })();
}

// `actor` differs from `kid` when a parent records a pass for a kid.
function pass(job_id, kid, actor = kid) {
  return db.transaction(() => {
    const j = getJob(job_id);
    if (!j) fail(404, "No such job.");
    if (j.state !== "open") fail(409, "That job is not open any more.");
    if (!kids().includes(kid)) fail(400, "That is not one of the kids.");
    const already = db.prepare("SELECT 1 FROM events WHERE job_id=? AND kid=? AND kind='pass'").get(job_id, kid);
    if (!already) log("pass", { chore_id: j.chore_id, job_id, kid, actor });
  })();
}

function release(job_id, kid) {
  return db.transaction(() => {
    const j = getJob(job_id);
    if (!j) fail(404, "No such job.");
    if (j.state !== "claimed" || j.claimed_by !== kid) fail(409, "That is not yours to give back.");
    db.prepare("UPDATE jobs SET state='open', claimed_by=NULL, claimed_at=NULL WHERE id=?").run(job_id);
    log("released", { chore_id: j.chore_id, job_id, kid, actor: kid });
    fire({ kind: "released", job: job_id, chore: j.chore, kid });
  })();
}

function markDone(job_id, kid) {
  return db.transaction(() => {
    const j = getJob(job_id);
    if (!j) fail(404, "No such job.");
    if (j.state !== "claimed" || j.claimed_by !== kid) fail(409, "That is not yours to finish.");
    const seq = log("done", { chore_id: j.chore_id, job_id, kid, actor: kid });
    db.prepare("UPDATE jobs SET state='done', done_at=?, done_seq=? WHERE id=?").run(nowIso(), seq, job_id);
    if (j.auto_approve) approve(job_id, "auto");
    else fire({ kind: "done", job: job_id, chore: j.chore, kid });
    fire({ kind: "cheer", job: job_id, chore: j.chore, kid });   // kids loop: the kid's own "well done" toast
  })();
}

// CH2-3: a kid who tapped Done by mistake can take it back within 5 minutes, while no adult has acted on it. The rotation counts a job only
// once it is done, so clearing done_seq puts the rotation back exactly where it was.
const UNDO_WINDOW_MS = 5 * 60 * 1000;
function undoDone(job_id, kid, now = Date.now()) {
  return db.transaction(() => {
    const j = getJob(job_id);
    if (!j) fail(404, "No such job.");
    if (j.state !== "done" || j.claimed_by !== kid) fail(409, "That one can't be taken back now.");
    if (now - Date.parse(j.done_at) > UNDO_WINDOW_MS) fail(409, "It has been more than 5 minutes. Ask a parent to send it back.");
    db.prepare("UPDATE jobs SET state='claimed', done_at=NULL, done_seq=NULL WHERE id=?").run(job_id);
    log("undone", { chore_id: j.chore_id, job_id, kid, actor: kid });
  })();
}

// A parent can finish a claimed job for the kid and approve it in one step (the kid did the work but never tapped Done).
// Same bookkeeping as the kid tapping Done, so the rotation and the pay screen see it exactly the same way; the log says who did it.
function completeFor(job_id, adult, pay_cents) {
  return db.transaction(() => {
    const j = getJob(job_id);
    if (!j) fail(404, "No such job.");
    if (j.state !== "claimed" || !j.claimed_by) fail(409, "That job is not being done by anyone right now.");
    const seq = log("done", { chore_id: j.chore_id, job_id, kid: j.claimed_by, actor: adult, note: "marked done by a parent" });
    db.prepare("UPDATE jobs SET state='done', done_at=?, done_seq=? WHERE id=?").run(nowIso(), seq, job_id);
    approve(job_id, adult, pay_cents);
  })();
}

// ---- adult actions: jobs
function approve(job_id, adult, pay_cents) {
  return db.transaction(() => {
    const j = getJob(job_id);
    if (!j) fail(404, "No such job.");
    if (j.state !== "done") fail(409, "That job is not waiting for approval.");
    const pay = pay_cents == null ? j.pay_cents : cleanPay(pay_cents);
    db.prepare("UPDATE jobs SET state='approved', pay_cents=?, approved_by=?, approved_at=? WHERE id=?").run(pay, adult, nowIso(), job_id);
    log("approved", { chore_id: j.chore_id, job_id, kid: j.claimed_by, actor: adult, note: money(pay) });
    fire({ kind: "approved", job: job_id, chore: j.chore, money: money(pay), kid: j.claimed_by });
  })();
}

function reject(job_id, adult, note) {
  return db.transaction(() => {
    const j = getJob(job_id);
    if (!j) fail(404, "No such job.");
    if (j.state !== "done") fail(409, "That job is not waiting for approval.");
    db.prepare("UPDATE jobs SET state='claimed', done_at=NULL, done_seq=NULL WHERE id=?").run(job_id);
    log("rejected", { chore_id: j.chore_id, job_id, kid: j.claimed_by, actor: adult, note: note ? String(note).slice(0, 200) : null });
    fire({ kind: "rejected", job: job_id, chore: j.chore, kid: j.claimed_by, note: note ? String(note).slice(0, 120) : null });
  })();
}

function cancel(job_id, adult) {
  return db.transaction(() => {
    const j = getJob(job_id);
    if (!j) fail(404, "No such job.");
    if (!["open", "claimed", "done", "approved"].includes(j.state)) fail(409, "That job can't be cancelled now.");
    db.prepare("UPDATE jobs SET state='cancelled' WHERE id=?").run(job_id);
    log("cancelled", { chore_id: j.chore_id, job_id, kid: j.claimed_by, actor: adult });
  })();
}

// ---- money
function balances() {
  const out = {};
  for (const k of kids()) out[k] = { kid: k, pending_cents: 0, owed_cents: 0, owed_jobs: 0, paid_cents: 0 };
  for (const r of db.prepare("SELECT claimed_by AS kid, state, COUNT(*) AS n, SUM(pay_cents) AS c FROM jobs WHERE state IN ('done','approved') GROUP BY claimed_by, state").all()) {
    if (!out[r.kid]) continue;
    if (r.state === "done") out[r.kid].pending_cents = r.c;
    else { out[r.kid].owed_cents = r.c; out[r.kid].owed_jobs = r.n; }
  }
  for (const r of db.prepare("SELECT kid, SUM(total_cents) AS c FROM payouts GROUP BY kid").all()) if (out[r.kid]) out[r.kid].paid_cents = r.c;
  return out;
}

// CH2-1: `expect_cents` is the total the adult's screen showed. If something was approved (or sent back) in between, refuse instead of
// recording a different sum than the cash handed over. Optional, so older callers keep working.
function payout(kid, adult, note, expect_cents) {
  return db.transaction(() => {
    const rows = db.prepare("SELECT id, pay_cents FROM jobs WHERE state='approved' AND claimed_by=?").all(kid);
    if (!rows.length) fail(409, `${kid} has nothing approved to pay.`);
    const total = rows.reduce((s, r) => s + r.pay_cents, 0);
    if (expect_cents != null && Number(expect_cents) !== total) fail(409, `The total changed (it is now ${money(total)}). Check it and tap again.`);
    const pid = db.prepare("INSERT INTO payouts (kid, total_cents, jobs_count, paid_at, paid_by, note) VALUES (?,?,?,?,?,?)")
      .run(kid, total, rows.length, nowIso(), adult, note ? String(note).slice(0, 200) : null).lastInsertRowid;
    db.prepare("UPDATE jobs SET state='paid', payout_id=? WHERE state='approved' AND claimed_by=?").run(pid, kid);
    log("paid", { kid, actor: adult, note: `${money(total)} for ${rows.length} job${rows.length > 1 ? "s" : ""}` });
    fire({ kind: "paid", kid, money: money(total), note: `${rows.length} job${rows.length > 1 ? "s" : ""} paid.` });
    return { id: pid, total_cents: total, jobs: rows.length };
  })();
}

module.exports = {
  HttpError, setHook, PEOPLE, kids, viewer, waitingOn, getJob, addChore, updateChore, postJob, autoOpen,
  setAway, clearAway, awayList, take, pass, release, markDone, undoDone, completeFor, approve, reject, cancel, balances, payout, money, log,
};
