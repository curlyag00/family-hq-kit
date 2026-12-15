/*
 * pets.js - pets, their reminders (vaccines, medication, checkups, grooming) and what was done (2026-10-30).
 *
 * A reminder has a due date and optionally repeats every N months. Marking it done writes a pet_log row and moves the due date on
 * (or clears it for a one-off); deleting that log row puts the old date back unless someone edited the reminder since.
 * Pure helpers take the db handle and a "today" string so they can be tested without a clock.
 */
const sched = require("./schedule");

const KINDS = ["vaccine", "medication", "visit", "grooming", "other"];
const SOON_DAYS = 30;     // a vet appointment needs more notice than a chore

function status(rem, today) {
  if (!rem.due_on) return { status: "none", days_left: null };
  const days_left = sched.daysBetween(today, rem.due_on);
  return { status: days_left < 0 ? "overdue" : days_left <= SOON_DAYS ? "soon" : "ok", days_left };
}

// "3 years", "8 months": how old, for the card. null without a birthday.
function ageText(birthday, today) {
  if (!birthday) return null;
  const [by, bm] = birthday.split("-").map(Number), [ty, tm, td] = today.split("-").map(Number);
  let months = (ty - by) * 12 + (tm - bm);
  if (td < Number(birthday.split("-")[2])) months -= 1;
  if (months < 0) return null;
  if (months < 24) return `${months} month${months === 1 ? "" : "s"}`;
  return `${Math.floor(months / 12)} years`;
}

function overview(db, today = sched.today()) {
  const pets = db.prepare("SELECT * FROM pets ORDER BY passed_on IS NOT NULL, name").all();
  const rems = db.prepare("SELECT * FROM pet_reminders ORDER BY COALESCE(due_on, '9999'), id").all();
  const logs = db.prepare("SELECT * FROM pet_log ORDER BY done_on DESC, id DESC").all();
  return {
    today,
    pets: pets.map((p) => ({
      ...p, age: ageText(p.birthday, today),
      reminders: rems.filter((r) => r.pet_id === p.id).map((r) => ({ ...r, ...status(r, today) })),
      log: logs.filter((l) => l.pet_id === p.id).slice(0, 12),
    })),
  };
}

// Reminders worth showing on Today: overdue, or due within two weeks.
function dueSoon(db, today = sched.today(), days = 14) {
  return db.prepare("SELECT r.*, p.name AS pet_name FROM pet_reminders r JOIN pets p ON p.id = r.pet_id WHERE r.due_on IS NOT NULL AND p.passed_on IS NULL ORDER BY r.due_on, r.id").all()
    .map((r) => ({ ...r, ...status(r, today) })).filter((r) => r.days_left <= days);
}

function done(db, id, { date, cost, notes, by }, today = sched.today()) {
  const r = db.prepare("SELECT * FROM pet_reminders WHERE id=?").get(id);
  if (!r) return { status: 404, error: "not found" };
  const on = date || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(on)) return { status: 400, error: "date must be YYYY-MM-DD" };
  if (on > today) return { status: 400, error: "date is in the future" };
  const c = cost == null || cost === "" ? null : Number(cost);
  if (c != null && (!Number.isFinite(c) || c < 0 || c > 100000)) return { status: 400, error: "cost must be a number" };
  const next = r.every_months ? sched.addMonths(on, r.every_months) : null;
  const logId = db.transaction(() => {
    const info = db.prepare("INSERT INTO pet_log (pet_id, reminder_id, title, kind, done_on, cost, notes, due_was, due_now, done_by) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run(r.pet_id, r.id, r.title, r.kind, on, c, notes || null, r.due_on, next, by || null);
    db.prepare("UPDATE pet_reminders SET due_on=? WHERE id=?").run(next, r.id);
    return info.lastInsertRowid;
  })();
  return { status: 201, id: logId, due_on: next };
}

// Undo a "done": the log row goes and the date goes back, unless the reminder was changed since.
function undoLog(db, id) {
  const l = db.prepare("SELECT * FROM pet_log WHERE id=?").get(id);
  if (!l) return { status: 404, error: "not found" };
  db.transaction(() => {
    if (l.reminder_id != null) db.prepare("UPDATE pet_reminders SET due_on=? WHERE id=? AND due_on IS ?").run(l.due_was, l.reminder_id, l.due_now);
    db.prepare("DELETE FROM pet_log WHERE id=?").run(l.id);
  })();
  return { status: 200 };
}

// A one-off entry with no reminder (a visit that was not scheduled, a grooming).
function logVisit(db, petId, b, by, today = sched.today()) {
  const pet = db.prepare("SELECT id FROM pets WHERE id=?").get(petId);
  if (!pet) return { status: 404, error: "not found" };
  const title = String(b.title || "").trim().slice(0, 80);
  if (!title) return { status: 400, error: "title is required" };
  const kind = KINDS.includes(b.kind) ? b.kind : "other";
  const on = b.done_on || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(on) || on > today) return { status: 400, error: "done_on must be a date, not in the future" };
  const c = b.cost == null || b.cost === "" ? null : Number(b.cost);
  if (c != null && (!Number.isFinite(c) || c < 0 || c > 100000)) return { status: 400, error: "cost must be a number" };
  const info = db.prepare("INSERT INTO pet_log (pet_id, reminder_id, title, kind, done_on, cost, notes, done_by) VALUES (?,?,?,?,?,?,?,?)")
    .run(pet.id, null, title, kind, on, c, String(b.notes || "").trim().slice(0, 300) || null, by || null);
  return { status: 201, id: info.lastInsertRowid };
}

module.exports = { KINDS, SOON_DAYS, status, ageText, overview, dueSoon, done, undoLog, logVisit };
