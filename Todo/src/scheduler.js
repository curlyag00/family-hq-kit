/*
 * scheduler.js - the "not done at its due time" pushes. Once a minute (server.js) tick() asks due.js what is due, CLAIMS each push
 * in the pushes table (UNIQUE task+kind+person) BEFORE sending so a restart or a second tick can never send it twice, then sends
 * it through the hub's notification service (quiet hours, mute and urgency are the hub's job; a held or muted push counts as
 * handled). A person with no phone registered gets sent:0 - recorded, not an error. A hub that did not answer releases the claim
 * so the next minute tries again (until the push is 12 hours stale).
 */
const { db } = require("./db");
const T = require("./time");
const S = require("./store");
const { duePushes, digestPushes, listPushes } = require("./due");

const TRANSIENT = /^hub (unreachable|5\d\d)/;

function text(kind, task, to) {
  const when = task.due_time ? fmt(task.due_time) : null;
  const mine = to === task.assignee;
  if (kind === "remind") return { title: `Reminder: ${task.title}`, body: task.due_time ? `Due at ${fmt(task.due_time)}` : "Due today" };
  if (mine) return { title: `Due now: ${task.title}`, body: task.created_by !== task.assignee ? `From ${S.nameOf(task.created_by)}${when ? `, due ${when}` : ""}` : (when ? `Due ${when}` : "Due today") };
  return { title: `${S.nameOf(task.assignee)} hasn't finished: ${task.title}`, body: `It was due ${when || "today"}` };
}
function fmt(t) { const h = +t.slice(0, 2); return `${h % 12 || 12}${t.slice(3) === "00" ? "" : ":" + t.slice(3)} ${h < 12 ? "am" : "pm"}`; }

// send({to, title, body, link, tag, urgency, app}) -> { ok, sent, error?, held?, muted? }
async function tick({ now = new Date(), send }) {
  const open = db.prepare("SELECT * FROM tasks WHERE done_at IS NULL AND deleted_at IS NULL AND due_date IS NOT NULL").all();
  const sent = new Set(db.prepare("SELECT task_id, kind, to_email FROM pushes").all().map((p) => `${p.task_id}|${p.kind}|${p.to_email}`));
  const settings = db.prepare("SELECT * FROM person_settings").all();
  const dueTimes = new Map(settings.filter((s) => s.due_time).map((s) => [s.email, s.due_time]));
  const todo = duePushes(open, sent, T.today(now), T.nowTime(now), (e) => dueTimes.get(e));
  const results = [];
  for (const { task, kind, to } of todo) {
    const claim = db.prepare("INSERT OR IGNORE INTO pushes (task_id, occ_date, kind, to_email) VALUES (?,?,?,?)").run(task.id, task.due_date, kind, to);
    if (!claim.changes) continue;
    const { title, body } = text(kind, task, to);
    const r = await send({ to, title, body, link: `/todo/#task=${task.id}`, tag: `todo-${task.id}-${task.due_date}`, urgency: "normal", app: "todo" });
    let result;
    if (r.ok) result = r.sent ? "sent" : r.held ? "held (quiet hours)" : "muted";
    else if (TRANSIENT.test(r.error || "")) { db.prepare("DELETE FROM pushes WHERE task_id=? AND kind=? AND to_email=?").run(task.id, kind, to); results.push({ task: task.id, kind, to, result: "retry" }); continue; }
    else result = `not delivered: ${r.error || "nothing sent"}`;   // e.g. no phone registered: fine, recorded
    db.prepare("UPDATE pushes SET result=? WHERE task_id=? AND kind=? AND to_email=?").run(result, task.id, kind, to);
    S.log(task.id, null, "pushed", `${kind === "remind" ? "Reminder" : "Due"} push to ${S.nameOf(to)}: ${result}`);
    results.push({ task: task.id, kind, to, result });
  }
  // Morning digest: one push per person for tasks still open from before today (TD-3).
  for (const d of digestPushes(open, sent, T.today(now), T.nowTime(now))) {
    const claim = db.prepare("INSERT OR IGNORE INTO pushes (task_id, occ_date, kind, to_email) VALUES (0,?,?,?)").run(T.today(now), d.kind, d.to);
    if (!claim.changes) continue;
    const n = d.tasks.length, first = d.tasks.slice(0, 3).map((t) => t.title).join(", ");
    const r = await send({ to: d.to, title: n === 1 ? "1 task still open" : `${n} tasks still open`, body: n > 3 ? `${first} and ${n - 3} more` : first, link: "/todo/", tag: `todo-digest-${d.to}`, urgency: "normal", app: "todo" });
    let result;
    if (r.ok) result = r.sent ? "sent" : r.held ? "held (quiet hours)" : "muted";
    else if (TRANSIENT.test(r.error || "")) { db.prepare("DELETE FROM pushes WHERE task_id=0 AND kind=? AND to_email=?").run(d.kind, d.to); results.push({ digest: d.to, result: "retry" }); continue; }
    else result = `not delivered: ${r.error || "nothing sent"}`;
    db.prepare("UPDATE pushes SET result=? WHERE task_id=0 AND kind=? AND to_email=?").run(result, d.kind, d.to);
    results.push({ digest: d.to, tasks: n, result });
  }
  // TD2-5: the quiet morning list, for whoever turned it on. urgency low: it never buzzes in quiet hours.
  for (const d of listPushes(open, settings, sent, T.today(now), T.nowTime(now))) {
    const claim = db.prepare("INSERT OR IGNORE INTO pushes (task_id, occ_date, kind, to_email) VALUES (0,?,?,?)").run(T.today(now), d.kind, d.to);
    if (!claim.changes) continue;
    const n = d.tasks.length, names = d.tasks.slice(0, 4).map((t) => (t.icon ? t.icon + " " : "") + t.title).join(", ");
    const r = await send({ to: d.to, title: n === 1 ? "Your task today" : `Your ${n} tasks today`, body: n > 4 ? `${names} and ${n - 4} more` : names, link: "/todo/", tag: `todo-list-${d.to}`, urgency: "low", app: "todo" });
    let result;
    if (r.ok) result = r.sent ? "sent" : r.held ? "held (quiet hours)" : "muted";
    else if (TRANSIENT.test(r.error || "")) { db.prepare("DELETE FROM pushes WHERE task_id=0 AND kind=? AND to_email=?").run(d.kind, d.to); results.push({ list: d.to, result: "retry" }); continue; }
    else result = `not delivered: ${r.error || "nothing sent"}`;
    db.prepare("UPDATE pushes SET result=? WHERE task_id=0 AND kind=? AND to_email=?").run(result, d.kind, d.to);
    results.push({ list: d.to, tasks: n, result });
  }
  return results;
}

// The short "done" push to the person who gave the task (A3). urgency low: it never buzzes at night.
async function pushDone({ row, send }) {
  if (!row || row.skipped || !row.done_by || row.created_by === row.done_by) return null;
  const to = row.created_by;
  const claim = db.prepare("INSERT OR IGNORE INTO pushes (task_id, occ_date, kind, to_email) VALUES (?,?,?,?)").run(row.id, row.due_date, "done", to);
  if (!claim.changes) return null;
  const r = await send({ to, title: `${S.nameOf(row.done_by)} finished: ${row.title}`, body: "", link: `/todo/#task=${row.id}`, tag: `todo-${row.id}-done`, urgency: "low", app: "todo" });
  db.prepare("UPDATE pushes SET result=? WHERE task_id=? AND kind='done' AND to_email=?").run(r.ok ? (r.sent ? "sent" : "held") : `not delivered: ${r.error || ""}`, row.id, to);
  return r;
}

// TD2-1: a note the assignee writes on a task somebody else gave reaches the giver ("I'm stuck", "need a ride"). At most one push per task per
// recipient per 10 minutes (the pushes table's unique key carries the window), urgency normal, hub quiet hours apply.
async function pushNote({ row, writer, text, send, now = new Date() }) {
  if (!row || !writer || row.assignee !== writer.email || row.created_by === writer.email) return null;
  const to = row.created_by;
  const kind = `note:${Math.floor(now.getTime() / 600000)}`;
  const claim = db.prepare("INSERT OR IGNORE INTO pushes (task_id, occ_date, kind, to_email) VALUES (?,?,?,?)").run(row.id, row.due_date, kind, to);
  if (!claim.changes) return null;
  const r = await send({ to, title: `${S.nameOf(writer.email)} wrote on: ${row.title}`, body: String(text || "").slice(0, 140), link: `/todo/#task=${row.id}`, tag: `todo-${row.id}-note`, urgency: "normal", app: "todo" });
  db.prepare("UPDATE pushes SET result=? WHERE task_id=? AND kind=? AND to_email=?").run(r.ok ? (r.sent ? "sent" : "held") : `not delivered: ${r.error || ""}`, row.id, kind, to);
  return r;
}

// TD-2: tell the parent who gave the task that a kid asked for more time, and tell the kid the answer. Hub rules (quiet hours, mute) apply.
async function pushTimeAsk({ request, row, send }) {
  return send({ to: row.created_by, title: `${S.nameOf(request.requested_by)} asks for more time: ${row.title}`,
    body: `Until ${request.new_date}${request.new_time ? " " + fmt(request.new_time) : ""}${request.note ? ". " + request.note : ""}`,
    link: `/todo/#task=${row.id}`, tag: `todo-${row.id}-timeask`, urgency: "normal", app: "todo" });
}
async function pushTimeAnswer({ request, row, approved, send }) {
  return send({ to: request.requested_by, title: approved ? `More time: ${row.title}` : `No extra time: ${row.title}`,
    body: approved ? `New date ${request.new_date}${request.new_time ? " " + fmt(request.new_time) : ""}${request.decision_note ? ". " + request.decision_note : ""}` : (request.decision_note || "Please get it done by the original date."),
    link: `/todo/#task=${row.id}`, tag: `todo-${row.id}-timeanswer`, urgency: "normal", app: "todo" });
}

module.exports = { tick, pushNote, pushDone, text, pushTimeAsk, pushTimeAnswer };
