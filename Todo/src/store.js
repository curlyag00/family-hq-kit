/*
 * store.js - the tasks. All the rules live here (and in perms.js / repeat.js) so the tests can drive them without HTTP.
 * Every function that changes anything takes the VIEWER and checks perms.js itself: the browser decides nothing.
 */
const path = require("path");
const { db } = require("./db");
const T = require("./time");
const R = require("./repeat");
const P = require("./perms");

const PEOPLE = require(process.env.PEOPLE_MODULE || path.join(__dirname, "..", "..", "access", "people"));

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new HttpError(status, message); };

const nowIso = () => new Date().toISOString();
const MAX_TITLE = 140, MAX_NOTES = 4000, MAX_ITEMS = 60, MAX_NOTE = 1000, MAX_TEMPLATES = 40;
const { guessIcon, ICON_CHOICES } = require("../public/parse");

// ---- people
function viewer(email) {
  const p = PEOPLE.find(email);
  return p ? { email: p.email, name: p.name, adult: p.adult, kid: p.kid, private: p.private } : null;
}
const people = () => PEOPLE.people().map((p) => ({ email: p.email, name: p.name, adult: p.adult, kid: p.kid }));
const nameOf = (email) => (PEOPLE.find(email) || {}).name || (email ? String(email).split("@")[0] : "someone");
const kids = () => PEOPLE.people().filter((p) => p.kid);

// ---- reading
function checklistOf(id) {
  return db.prepare("SELECT id, text, done FROM checklist WHERE task_id=? ORDER BY pos, id").all(id).map((c) => ({ id: c.id, text: c.text, done: !!c.done }));
}

function view(row, v, { full = false } = {}) {
  const items = checklistOf(row.id);
  const rule = row.repeat ? JSON.parse(row.repeat) : null;
  const t = {
    id: row.id, series_id: row.series_id, title: row.title, notes: row.notes,
    assignee: row.assignee, assignee_name: nameOf(row.assignee), created_by: row.created_by, created_by_name: nameOf(row.created_by),
    due_date: row.due_date, due_time: row.due_time, remind_at: row.remind_at,
    repeat: rule, repeat_text: rule ? R.describe(rule) : "", important: !!row.important, icon: row.icon || null,
    done_at: row.done_at, done_by: row.done_by, skipped: !!row.skipped,
    checklist: items, checklist_done: items.filter((c) => c.done).length, checklist_total: items.length,
  };
  const now = Date.now();
  t.can = Object.fromEntries(["edit", "delete", "complete", "reopen", "skip", "note", "check", "assign"].map((a) => [a, P.can(v, a, row, now)]));
  t.can.skip = t.can.skip && !!rule && !row.done_at;
  const tr = pendingRequest(row.id);
  t.time_request = tr ? { id: tr.id, new_date: tr.new_date, new_time: tr.new_time, note: tr.note, by: tr.requested_by, by_name: nameOf(tr.requested_by), at: tr.created_at } : null;
  t.can.ask_time = !v.adult && P.can(v, "ask_time", row, now) && !t.can.edit && !tr;
  t.can.decide_time = !!tr && !!v.adult;
  t.can.withdraw_time = !!tr && tr.requested_by === v.email;
  t.locked = !t.can.edit;
  const note = db.prepare("SELECT who, text FROM activity WHERE task_id=? AND kind='note' ORDER BY id DESC LIMIT 1").get(row.id);
  t.last_note = note ? { who: nameOf(note.who), text: note.text } : null;
  if (full) t.activity = db.prepare("SELECT id, at, who, kind, text FROM activity WHERE task_id=? ORDER BY id").all(row.id).map((a) => ({ ...a, who_name: a.who ? nameOf(a.who) : null }));
  return t;
}

const pendingRequest = (taskId) => db.prepare("SELECT * FROM time_requests WHERE task_id=? AND status='pending'").get(taskId);
const rowOf = (id) => db.prepare("SELECT * FROM tasks WHERE id=? AND deleted_at IS NULL").get(id);
function getRow(v, id, action = "view") {
  const row = rowOf(id);
  if (!row || !P.can(v, "view", row)) fail(404, "No such task."); // a task you may not see does not exist for you
  if (action !== "view" && !P.can(v, action, row)) fail(403, REFUSE[action] || "You can't do that to this task.");
  return row;
}
const REFUSE = {
  edit: "A parent gave you this task, so you can't change it. You can tick it off and add a note.",
  delete: "A parent gave you this task, so you can't delete it.",
  skip: "A parent gave you this task, so you can't skip it.",
  complete: "Only the person this task is for can finish it.",
  reopen: "Only a parent can reopen this now.",
  assign: "Only a parent can give a task to someone else.",
  note: "You can't add to this task.", check: "You can't tick this task's list.",
};

const log = (taskId, who, kind, text = "") => db.prepare("INSERT INTO activity (task_id, who, kind, text) VALUES (?,?,?,?)").run(taskId, who, kind, String(text).slice(0, MAX_NOTE));

// Tasks the viewer may see. view "mine" = assigned to them; "family" = adults: everything (optionally one person).
function list(v, { scope = "mine", assignee = null, open = true, doneSince = null } = {}) {
  let where = "t.deleted_at IS NULL";
  const args = [];
  if (scope === "family") {
    if (!v.adult) fail(403, "Only Alex and Sam can see the family's tasks.");
    if (assignee) { where += " AND t.assignee=?"; args.push(String(assignee).toLowerCase()); }
  } else { where += " AND t.assignee=?"; args.push(v.email); }
  const states = [];
  if (open) states.push("t.done_at IS NULL");
  if (doneSince) { states.push("(t.done_at IS NOT NULL AND t.skipped=0 AND t.done_at >= ?)"); args.push(doneSince); }
  if (states.length) where += ` AND (${states.join(" OR ")})`;
  const rows = db.prepare(`SELECT * FROM tasks t WHERE ${where} ORDER BY t.due_date IS NULL, t.due_date, COALESCE(t.due_time,'99:99'), t.important DESC, t.id LIMIT 600`).all(...args);
  return rows.filter((r) => P.can(v, "view", r)).map((r) => view(r, v));
}

const get = (v, id) => view(getRow(v, id), v, { full: true });

// ---- validating what the browser sends
function clean(s, max, what) {
  const x = String(s ?? "").replace(/\r/g, "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
  if (x.length > max) fail(400, `${what} is too long (${max} characters at most).`);
  return x;
}
function validDate(d) {
  if (d == null || d === "") return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) fail(400, "The date must look like 2026-11-12.");
  if (T.addDays(d, 0) !== d || +d.slice(0, 4) < 2000 || +d.slice(0, 4) > 2100) fail(400, "That date doesn't exist.");
  return d;
}
function validTime(t, what = "time") {
  if (t == null || t === "") return null;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) fail(400, `The ${what} must look like 18:30.`);
  return t;
}
function validItems(items) {
  if (!Array.isArray(items)) return [];
  if (items.length > MAX_ITEMS) fail(400, `At most ${MAX_ITEMS} checklist items.`);
  return items.map((i) => ({ id: i && i.id ? Number(i.id) : null, text: clean(typeof i === "string" ? i : i && i.text, MAX_TITLE, "A checklist item").trim(), done: !!(i && i.done) })).filter((i) => i.text);
}
// TD2-4: one picture from the fixed set, or none
function validIcon(i) {
  if (i == null || i === "") return null;
  if (!ICON_CHOICES.includes(String(i))) fail(400, "Pick one of the pictures.");
  return String(i);
}
function validRule(r) {
  if (r == null || r === "") return null;
  const n = R.normalize(r);
  if (!n) fail(400, "That repeat isn't one I understand.");
  return n;
}

function setItems(taskId, items) {
  db.prepare("DELETE FROM checklist WHERE task_id=?").run(taskId);
  const ins = db.prepare("INSERT INTO checklist (task_id, pos, text, done) VALUES (?,?,?,?)");
  items.forEach((c, i) => ins.run(taskId, i, c.text, c.done ? 1 : 0));
}

// ---- creating
function create(v, b) {
  const title = clean(b.title, MAX_TITLE, "The title").trim();
  if (!title) fail(400, "Give the task a title.");
  // one task PER person (every task has exactly one assignee); a list of names makes one copy each
  const wanted = Array.isArray(b.assignees) && b.assignees.length ? b.assignees : [b.assignee || v.email];
  const assignees = [...new Set(wanted.map((x) => String(x).toLowerCase()))];
  if (assignees.length > 10) fail(400, "That's too many people.");
  for (const a of assignees) {
    if (!PEOPLE.find(a)) fail(400, "That isn't someone in the family.");
    if (!P.canCreateFor(v, a)) fail(403, "You can only make tasks for yourself.");
  }
  const rule = validRule(b.repeat);
  let due_date = validDate(b.due_date);
  const due_time = validTime(b.due_time);
  const remind_at = validTime(b.remind_at, "reminder time");
  if (rule && !due_date) due_date = T.today();
  if ((due_time || remind_at) && !due_date) due_date = T.today();
  if (rule && rule.type === "monthly" && !rule.day) rule.day = +due_date.slice(8, 10);
  if (rule && rule.type === "yearly" && !rule.month) { rule.month = +due_date.slice(5, 7); rule.day = +due_date.slice(8, 10); }
  if (rule && rule.type === "weekly" && !rule.days.length) rule.days = [T.weekday(due_date)];
  const notes = clean(b.notes, MAX_NOTES, "The notes");
  const items = validItems(b.checklist);
  const icon = "icon" in b ? validIcon(b.icon) : guessIcon(title);
  const made = db.transaction(() => assignees.map((assignee) => {
    const id = db.prepare(`INSERT INTO tasks (series_id, title, notes, assignee, created_by, due_date, due_time, remind_at, repeat, important, icon)
      VALUES (0,?,?,?,?,?,?,?,?,?,?)`).run(title, notes, assignee, v.email, due_date, due_time, remind_at, rule ? JSON.stringify(rule) : null, b.important ? 1 : 0, icon).lastInsertRowid;
    db.prepare("UPDATE tasks SET series_id=? WHERE id=?").run(id, id);
    setItems(id, items);
    log(id, v.email, "created", assignee === v.email ? `${v.name} made this` : `${v.name} gave this to ${nameOf(assignee)}`);
    return id;
  }))();
  if (made.length > 1) db.prepare(`UPDATE tasks SET group_id=? WHERE id IN (${made.map(() => "?").join(",")})`).run(made[0], ...made);
  const views = made.map((id) => view(rowOf(id), v, { full: true }));
  return Array.isArray(b.assignees) ? views : views[0];
}

// ---- editing
function update(v, id, b) {
  const row = getRow(v, id, "edit");
  const sets = {}, said = [];
  if ("title" in b) { const t = clean(b.title, MAX_TITLE, "The title").trim(); if (!t) fail(400, "Give the task a title."); if (t !== row.title) { sets.title = t; said.push("the title"); } }
  if ("notes" in b) { const n = clean(b.notes, MAX_NOTES, "The notes"); if (n !== row.notes) { sets.notes = n; said.push("the notes"); } }
  if ("due_date" in b) { const d = validDate(b.due_date); if (d !== row.due_date) { sets.due_date = d; said.push("the date"); } }
  if ("due_time" in b) { const t = validTime(b.due_time); if (t !== row.due_time) { sets.due_time = t; said.push("the time"); } }
  if ("remind_at" in b) { const t = validTime(b.remind_at, "reminder time"); if (t !== row.remind_at) { sets.remind_at = t; said.push("the reminder"); } }
  if ("repeat" in b) {
    const r = validRule(b.repeat);
    const s = r ? JSON.stringify(r) : null;
    if (s !== row.repeat) { sets.repeat = s; said.push("the repeat"); }
  }
  if ("important" in b && (b.important ? 1 : 0) !== row.important) { sets.important = b.important ? 1 : 0; said.push("the star"); }
  if ("icon" in b) { const i = validIcon(b.icon); if (i !== (row.icon || null)) { sets.icon = i; said.push("the picture"); } }
  if ("assignee" in b && String(b.assignee).toLowerCase() !== row.assignee) {
    if (!P.can(v, "assign", row)) fail(403, REFUSE.assign);
    const a = String(b.assignee).toLowerCase();
    if (!PEOPLE.find(a)) fail(400, "That isn't someone in the family.");
    sets.assignee = a; said.push("who it's for");
  }
  // a date is what a repeat or a time hangs on
  const finalDate = "due_date" in sets ? sets.due_date : row.due_date;
  const finalRepeat = "repeat" in sets ? sets.repeat : row.repeat;
  const finalTime = "due_time" in sets ? sets.due_time : row.due_time;
  const finalRemind = "remind_at" in sets ? sets.remind_at : row.remind_at;
  if (!finalDate && (finalRepeat || finalTime || finalRemind)) {
    if ("due_date" in sets) { sets.repeat = null; sets.due_time = null; sets.remind_at = null; } // the date was cleared: drop what depended on it
    else sets.due_date = T.today();
  }
  const rep = "repeat" in sets ? sets.repeat : row.repeat;
  if (rep) {
    const rule = JSON.parse(rep), d = "due_date" in sets ? sets.due_date : row.due_date;
    if (d) {
      if (rule.type === "monthly" && !rule.day) rule.day = +d.slice(8, 10);
      if (rule.type === "yearly" && !rule.month) { rule.month = +d.slice(5, 7); rule.day = +d.slice(8, 10); }
      if (rule.type === "weekly" && !rule.days.length) rule.days = [T.weekday(d)];
      sets.repeat = JSON.stringify(rule);
    }
  }
  return db.transaction(() => {
    const keys = Object.keys(sets);
    if (keys.length) db.prepare(`UPDATE tasks SET ${keys.map((k) => `${k}=@${k}`).join(", ")} WHERE id=@id`).run({ ...sets, id });
    if ("checklist" in b) {
      const items = validItems(b.checklist);
      const before = JSON.stringify(checklistOf(id).map((c) => [c.text, c.done]));
      if (before !== JSON.stringify(items.map((c) => [c.text, c.done]))) { setItems(id, items); said.push("the checklist"); }
    }
    if (said.length) log(id, v.email, "edited", `${v.name} changed ${said.join(", ")}`);
    // tasks made together for several people stay tied: the same edit goes to the others still open (never who it's for)
    if (row.group_id && (said.length || "checklist" in b)) {
      const shared = { ...sets }; delete shared.assignee;
      const items = "checklist" in b ? validItems(b.checklist) : null;
      const sibs = db.prepare("SELECT * FROM tasks WHERE group_id=? AND id<>? AND done_at IS NULL AND deleted_at IS NULL").all(row.group_id, id);
      for (const sib of sibs) {
        if (!P.can(v, "edit", sib)) continue;
        const k = Object.keys(shared);
        if (k.length) db.prepare(`UPDATE tasks SET ${k.map((x) => `${x}=@${x}`).join(", ")} WHERE id=@id`).run({ ...shared, id: sib.id });
        if (items) setItems(sib.id, items);
        if (said.length) log(sib.id, v.email, "edited", `${v.name} changed ${said.join(", ")} (for everyone it was given to)`);
        if ("due_date" in shared || "due_time" in shared || "remind_at" in shared) db.prepare("DELETE FROM pushes WHERE task_id=? AND kind IN ('due','remind')").run(sib.id);
      }
    }
    if ("assignee" in sets) log(id, v.email, "assigned", `${v.name} gave this to ${nameOf(sets.assignee)}`);
    // a changed date means the old "due" push no longer applies to the new moment
    if ("due_date" in sets || "due_time" in sets || "remind_at" in sets) db.prepare("DELETE FROM pushes WHERE task_id=? AND kind IN ('due','remind')").run(id);
    return view(rowOf(id), v, { full: true });
  })();
}

function toggleItem(v, id, itemId, done) {
  getRow(v, id, "check");
  const n = db.prepare("UPDATE checklist SET done=? WHERE id=? AND task_id=?").run(done ? 1 : 0, itemId, id).changes;
  if (!n) fail(404, "No such checklist item.");
  return view(rowOf(id), v, { full: true });
}

function addNote(v, id, text) {
  getRow(v, id, "note");
  const t = clean(text, MAX_NOTE, "The note").trim();
  if (!t) fail(400, "Type a note first.");
  log(id, v.email, "note", t);
  return view(rowOf(id), v, { full: true });
}

// ---- finishing
function spawnNext(row, doneOn) {
  const rule = row.repeat ? JSON.parse(row.repeat) : null;
  if (!rule) return null;
  const next = R.nextDue(rule, row.due_date || doneOn, doneOn);
  if (!next) return null;
  const id = db.prepare(`INSERT INTO tasks (series_id, title, notes, assignee, created_by, due_date, due_time, remind_at, repeat, important, group_id, icon)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(row.series_id, row.title, row.notes, row.assignee, row.created_by, next, row.due_time, row.remind_at, row.repeat, row.important, row.group_id, row.icon || null).lastInsertRowid;
  const ins = db.prepare("INSERT INTO checklist (task_id, pos, text, done) VALUES (?,?,?,0)");
  db.prepare("SELECT text FROM checklist WHERE task_id=? ORDER BY pos, id").all(row.id).forEach((c, i) => ins.run(id, i, c.text));
  log(id, null, "created", "Repeats from the last one");
  return id;
}

function finish(v, id, { skip = false, now = new Date() } = {}) {
  const row = getRow(v, id, skip ? "skip" : "complete");
  if (row.done_at) fail(409, "That one is already done.");
  if (skip && !row.repeat) fail(400, "Only a repeating task can be skipped.");
  return db.transaction(() => {
    const doneOn = T.today(now);
    const next = spawnNext(row, doneOn);
    db.prepare("UPDATE tasks SET done_at=?, done_by=?, skipped=?, spawned_id=? WHERE id=?").run(now.toISOString(), v.email, skip ? 1 : 0, next, id);
    log(id, v.email, skip ? "skipped" : "done", skip ? `${v.name} skipped this one` : `${v.name} finished this`);
    const task = view(db.prepare("SELECT * FROM tasks WHERE id=?").get(id), v, { full: true });
    return { task, next: next ? view(rowOf(next), v) : null, row: db.prepare("SELECT * FROM tasks WHERE id=?").get(id), skipped: skip };
  })();
}

function reopen(v, id) {
  const row = getRow(v, id, "reopen");
  if (!row.done_at) fail(409, "That one isn't done.");
  return db.transaction(() => {
    if (row.spawned_id) {
      const nx = db.prepare("SELECT * FROM tasks WHERE id=?").get(row.spawned_id);
      if (nx && nx.done_at) fail(409, "The next one is already done, so this one can't be reopened.");
      if (nx) db.prepare("DELETE FROM tasks WHERE id=?").run(nx.id); // checklist and activity go with it
    }
    db.prepare("UPDATE tasks SET done_at=NULL, done_by=NULL, skipped=0, spawned_id=NULL WHERE id=?").run(id);
    db.prepare("DELETE FROM pushes WHERE task_id=? AND kind='done'").run(id);
    log(id, v.email, "reopened", `${v.name} reopened this`);
    return view(rowOf(id), v, { full: true });
  })();
}

function remove(v, id) {
  const row = getRow(v, id, "delete");
  db.prepare("UPDATE tasks SET deleted_at=? WHERE id=?").run(nowIso(), id);
  log(id, v.email, "deleted", `${v.name} deleted this`);
  return { ok: true, title: row.title };
}
function restore(v, id) {
  const row = db.prepare("SELECT * FROM tasks WHERE id=? AND deleted_at IS NOT NULL").get(id);
  if (!row || !P.can(v, "delete", row)) fail(404, "No such task.");
  db.prepare("UPDATE tasks SET deleted_at=NULL WHERE id=?").run(id);
  log(id, v.email, "edited", `${v.name} brought this back`);
  return view(rowOf(id), v, { full: true });
}

// ---- TD-2: asking for more time. The kid never edits the date; an adult approves or declines.
function askTime(v, id, b) {
  const row = getRow(v, id);
  if (v.adult || !P.can(v, "ask_time", row)) fail(403, "You can ask for more time on a task a parent gave you.");
  if (pendingRequest(id)) fail(409, "You already asked about this one. Wait for the answer.");
  const date = validDate(b.due_date);
  if (!date) fail(400, "Pick the new date.");
  const time = validTime(b.due_time);
  if (date < T.today()) fail(400, "The new date can't be in the past.");
  if (date === row.due_date && (time == null || time === row.due_time)) fail(400, "That is the same date and time it already has.");
  if (row.due_date && date < row.due_date) fail(400, "Ask for a later date. This is for MORE time.");
  const note = clean(b.note, 300, "The note").trim();
  const info = db.prepare("INSERT INTO time_requests (task_id, requested_by, new_date, new_time, note) VALUES (?,?,?,?,?)").run(id, v.email, date, time, note);
  log(id, v.email, "time-asked", `${v.name} asked for more time: ${date}${time ? " " + time : ""}${note ? ". " + note : ""}`);
  return { request: db.prepare("SELECT * FROM time_requests WHERE id=?").get(info.lastInsertRowid), row, task: view(rowOf(id), v, { full: true }) };
}

function decideTime(v, id, approve, note) {
  const row = rowOf(id);
  if (!row || !P.can(v, "view", row)) fail(404, "No such task.");
  if (!v.adult) fail(403, "Only Alex and Sam can answer this.");
  const rq = pendingRequest(id);
  if (!rq) fail(409, "There is nothing waiting on this task.");
  const dnote = clean(note, 300, "The note").trim();
  return db.transaction(() => {
    db.prepare("UPDATE time_requests SET status=?, decided_by=?, decided_at=?, decision_note=? WHERE id=?").run(approve ? "approved" : "declined", v.email, nowIso(), dnote, rq.id);
    if (approve) {
      const time = rq.new_time || row.due_time;
      db.prepare("UPDATE tasks SET due_date=?, due_time=? WHERE id=?").run(rq.new_date, time, id);
      db.prepare("DELETE FROM pushes WHERE task_id=? AND kind IN ('due','remind')").run(id);   // the old due push no longer applies
      log(id, v.email, "edited", `${v.name} gave more time: now ${rq.new_date}${time ? " " + time : ""}${dnote ? ". " + dnote : ""}`);
    } else log(id, v.email, "time-declined", `${v.name} said no to more time${dnote ? ": " + dnote : ""}`);
    return { request: db.prepare("SELECT * FROM time_requests WHERE id=?").get(rq.id), row: rowOf(id), task: view(rowOf(id), v, { full: true }), approved: !!approve };
  })();
}

function withdrawTime(v, id) {
  const row = getRow(v, id);
  const rq = pendingRequest(id);
  if (!rq || rq.requested_by !== v.email) fail(404, "You have no request waiting on this task.");
  db.prepare("UPDATE time_requests SET status='withdrawn', decided_at=? WHERE id=?").run(nowIso(), rq.id);
  log(id, v.email, "time-withdrawn", `${v.name} took the request back`);
  return view(rowOf(row.id), v, { full: true });
}

// Pending requests an adult should answer (Today).
function pendingRequests() {
  return db.prepare(`SELECT r.*, t.title, t.assignee, t.due_date, t.due_time FROM time_requests r JOIN tasks t ON t.id=r.task_id
    WHERE r.status='pending' AND t.deleted_at IS NULL AND t.done_at IS NULL ORDER BY r.id`).all();
}

// ---- the family view for adults: per kid, how many are overdue / open
// TD2-2 (Alex, 2026-11-09): only tasks somebody ELSE gave count toward the week, the streak and the ring; a task a kid made for themselves does not.
// TD-4: a friendly picture of how the person is doing, from completion history only (nothing is stored for it).
// week_done = tasks finished in the last 7 days (today included); streak = consecutive days with at least one finish, counted back from today
// (or from yesterday while today has none yet, so a streak is never lost at breakfast); a broken streak is simply 0 and the page shows nothing.
// The ring: today_total = what is open and due today or earlier + what was finished today that was due today or earlier.
function progress(email, now = new Date()) {
  const today = T.today(now);
  const since = new Date(now.getTime() - 70 * 86400000).toISOString();
  const rows = db.prepare("SELECT done_at, due_date FROM tasks WHERE assignee=? AND done_at IS NOT NULL AND skipped=0 AND deleted_at IS NULL AND created_by<>assignee AND done_at>=?").all(email, since);
  const days = new Map();
  let todayDone = 0;
  for (const r of rows) {
    const d = T.today(new Date(r.done_at));
    days.set(d, (days.get(d) || 0) + 1);
    if (d === today && r.due_date && r.due_date <= today) todayDone++;
  }
  let weekDone = 0;
  for (let i = 0; i < 7; i++) weekDone += days.get(T.addDays(today, -i)) || 0;
  let streak = 0, d = days.has(today) ? today : T.addDays(today, -1);
  while (days.has(d)) { streak++; d = T.addDays(d, -1); }
  const openDue = db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE assignee=? AND done_at IS NULL AND deleted_at IS NULL AND due_date IS NOT NULL AND created_by<>assignee AND due_date<=?").get(email, today).n;
  const total = openDue + todayDone;
  return { week_done: weekDone, streak, today_total: total, today_done: todayDone, all_done: total > 0 && openDue === 0 };
}

function familySummary(today) {
  return kids().map((k) => {
    const open = db.prepare("SELECT due_date FROM tasks WHERE assignee=? AND done_at IS NULL AND deleted_at IS NULL").all(k.email);
    const overdue = open.filter((t) => t.due_date && t.due_date < today).length;
    return { name: k.name, email: k.email, open: open.length, overdue };
  });
}

// ---- TD2-3: saved checklists ("Bedtime routine"). Everyone sees them all (a list of steps, nothing private); the maker or a parent may delete one.
function templates() {
  return db.prepare("SELECT * FROM templates ORDER BY name COLLATE NOCASE, id").all()
    .map((t) => ({ id: t.id, name: t.name, items: JSON.parse(t.items), created_by: t.created_by, created_by_name: nameOf(t.created_by) }));
}
function addTemplate(v, b) {
  const name = clean(b.name, 60, "The name").trim();
  if (!name) fail(400, "Give the list a name.");
  const items = validItems(b.items).map((i) => i.text);
  if (!items.length) fail(400, "A saved list needs at least one step.");
  if (db.prepare("SELECT COUNT(*) AS n FROM templates").get().n >= MAX_TEMPLATES) fail(400, `At most ${MAX_TEMPLATES} saved lists. Delete one first.`);
  const old = db.prepare("SELECT id, created_by FROM templates WHERE name=? COLLATE NOCASE").get(name);
  if (old) {   // same name: replace it, if this person may
    if (old.created_by !== v.email && !v.adult) fail(403, "Someone else saved a list with that name.");
    db.prepare("UPDATE templates SET items=? WHERE id=?").run(JSON.stringify(items), old.id);
  } else db.prepare("INSERT INTO templates (name, items, created_by) VALUES (?,?,?)").run(name, JSON.stringify(items), v.email);
  return templates();
}
function removeTemplate(v, id) {
  const t = db.prepare("SELECT * FROM templates WHERE id=?").get(id);
  if (!t) fail(404, "No such list.");
  if (t.created_by !== v.email && !v.adult) fail(403, "Only the person who saved it, or a parent, can delete it.");
  db.prepare("DELETE FROM templates WHERE id=?").run(id);
  return templates();
}

// ---- TD2-5: per-person due time (a task with a date and no time) and the quiet morning "your list today" push.
// Anyone sets their own; a parent sets anyone's.
function settingsFor(email) {
  const s = db.prepare("SELECT * FROM person_settings WHERE email=?").get(String(email || "").toLowerCase());
  return { email, due_time: (s && s.due_time) || T.DEFAULT_DUE_TIME, due_time_set: !!(s && s.due_time), list_push: !!(s && s.list_push), list_time: (s && s.list_time) || "07:00" };
}
function allSettings(v) {
  return (v.adult ? people() : people().filter((p) => p.email === v.email)).map((p) => ({ ...settingsFor(p.email), name: p.name, kid: p.kid }));
}
function setSettings(v, email, b) {
  email = String(email || "").toLowerCase();
  if (!PEOPLE.find(email)) fail(404, "That isn't someone in the family.");
  if (email !== v.email && !v.adult) fail(403, "Only a parent can change someone else's settings.");
  const cur = settingsFor(email);
  const due = "due_time" in b ? validTime(b.due_time, "usual due time") : (cur.due_time_set ? cur.due_time : null);
  const lp = "list_push" in b ? (b.list_push ? 1 : 0) : (cur.list_push ? 1 : 0);
  const lt = "list_time" in b ? (validTime(b.list_time, "list time") || "07:00") : cur.list_time;
  db.prepare(`INSERT INTO person_settings (email, due_time, list_push, list_time, updated_by, updated_at) VALUES (?,?,?,?,?,?)
    ON CONFLICT(email) DO UPDATE SET due_time=excluded.due_time, list_push=excluded.list_push, list_time=excluded.list_time, updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
    .run(email, due, lp, lt, v.email, nowIso());
  if (due !== (cur.due_time_set ? cur.due_time : null)) // the moment of every untimed open task moved: re-arm their due pushes
    db.prepare("DELETE FROM pushes WHERE kind='due' AND task_id IN (SELECT id FROM tasks WHERE assignee=? AND due_time IS NULL AND done_at IS NULL)").run(email);
  return settingsFor(email);
}

// ---- TD2-6: one family goal ("5 tasks each this week = movie night"). Counts only: tasks a PARENT gave (TD2-2's rule), finished since Monday.
function weekStart(today) { const wd = T.weekday(today); return T.addDays(today, -((wd + 6) % 7)); }
function goal(now = new Date()) {
  const g = db.prepare("SELECT * FROM family_goal WHERE id=1").get();
  if (!g) return null;
  const today = T.today(now), from = weekStart(today);
  const kidsNow = kids().map((k) => {
    const done = db.prepare("SELECT done_at FROM tasks WHERE assignee=? AND done_at IS NOT NULL AND skipped=0 AND deleted_at IS NULL AND created_by<>assignee AND done_at>=?")
      .all(k.email, new Date(Date.parse(from + "T00:00:00Z") - 86400000).toISOString()).filter((r) => T.today(new Date(r.done_at)) >= from).length;
    return { email: k.email, name: k.name, done: Math.min(done, g.per_kid), reached: done >= g.per_kid };
  });
  const total = kidsNow.reduce((s, k) => s + k.done, 0), target = g.per_kid * kidsNow.length;
  return { per_kid: g.per_kid, reward: g.reward, week_start: from, ends: T.addDays(from, 6), kids: kidsNow, total, target, reached: kidsNow.length > 0 && kidsNow.every((k) => k.reached) };
}
// A kid sees the family total and their own count, never a brother's or sister's.
function goalFor(v) {
  const g = goal();
  if (!g || v.adult) return g;
  const me = g.kids.find((k) => k.email === v.email);
  return { per_kid: g.per_kid, reward: g.reward, week_start: g.week_start, ends: g.ends, total: g.total, target: g.target, reached: g.reached, mine: me ? { done: me.done, reached: me.reached } : null };
}
function setGoal(v, b) {
  if (!v.adult) fail(403, "Only Alex and Sam can set the family goal.");
  if (b.per_kid == null || b.per_kid === "" || b.per_kid === 0) { db.prepare("DELETE FROM family_goal WHERE id=1").run(); return null; }
  const n = Number(b.per_kid);
  if (!Number.isInteger(n) || n < 1 || n > 50) fail(400, "Pick 1 to 50 tasks each.");
  const reward = clean(b.reward, 80, "The reward").trim();
  if (!reward) fail(400, "Say what the family earns (movie night, pizza ...).");
  db.prepare("INSERT INTO family_goal (id, per_kid, reward, set_by, set_at) VALUES (1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET per_kid=excluded.per_kid, reward=excluded.reward, set_by=excluded.set_by, set_at=excluded.set_at")
    .run(n, reward, v.email, nowIso());
  return goal();
}

module.exports = {
  templates, addTemplate, removeTemplate, settingsFor, allSettings, setSettings, goal, goalFor, setGoal, weekStart,
  HttpError, fail, viewer, people, nameOf, kids, list, get, create, update, toggleItem, addNote, finish, reopen, remove, restore,
  familySummary, progress, rowOf, view, log, nowIso, askTime, decideTime, withdrawTime, pendingRequests,
};
