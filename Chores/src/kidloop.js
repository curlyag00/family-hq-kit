/*
 * kidloop.js - the kids loop (CH-2 + INT-10, overnight queue 2026-12-02): each kid's earnings (this week / this month / lifetime), a chore
 * streak and their own savings goal.
 *
 * EARNED = pay of jobs a parent approved (approved or paid), counted on the day the work was finished (done_at, Central time). Summed in
 * SQL, so it is never capped like the 60-row history list. Waiting-for-OK money is not "earned" yet (the jar card shows it separately).
 * Weeks run Monday to Sunday (Sunday is payday).
 *
 * STREAK = days with at least one chore finished, counted back from today. A day with nothing assigned to the kid neither adds nor breaks
 * it; the streak breaks on a MISSED day: a day a job the kid held was due (jobs.due) and it was not finished by the end of that day.
 * (This app has only extra, paid chores and no daily assignments, so "assigned" = a due date on a job the kid took.) Today is never
 * missed yet: the day is not over.
 *
 * GOAL = the kid's own (name + amount). Progress = what they earned for work finished on or after the day they set it; changing the name
 * or amount keeps that day, deleting it and making a new one starts again.
 *
 * PRIVACY: a kid gets only their own numbers; parents get all three, read-only (a goal is the kid's to set); anyone else 403 (route).
 */
const { db } = require("./db");
const { today, localDate, addDays } = require("./time");
const S = require("./store");
const P = require("./pause");

const fail = (status, message) => { throw new S.HttpError(status, message); };
const EARNED = "state IN ('approved','paid') AND done_at IS NOT NULL";
const MAX_GOAL = 1000000;   // $10,000
const LOOKBACK_DAYS = 400;

// Monday of the week holding `day` (YYYY-MM-DD)
function weekStart(day) {
  const dow = new Date(day + "T12:00:00Z").getUTCDay();   // 0 Sunday
  return addDays(day, -((dow + 6) % 7));
}

// done_at is UTC; the week / month edges are Central days. Rows are read from a day early and filtered by their local date.
function earnings(kid, now = today()) {
  const week = weekStart(now), month = now.slice(0, 7) + "-01";
  const from = new Date(Date.parse((week < month ? week : month) + "T00:00:00Z") - 86400000).toISOString();
  const out = { week_cents: 0, month_cents: 0, lifetime_cents: 0, lifetime_jobs: 0 };
  const all = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(pay_cents), 0) AS c FROM jobs WHERE claimed_by=? AND ${EARNED}`).get(kid);
  out.lifetime_cents = all.c; out.lifetime_jobs = all.n;
  for (const r of db.prepare(`SELECT pay_cents, done_at FROM jobs WHERE claimed_by=? AND ${EARNED} AND done_at >= ?`).all(kid, from)) {
    const d = localDate(r.done_at);
    if (d > now) continue;
    if (d >= week) out.week_cents += r.pay_cents;
    if (d >= month) out.month_cents += r.pay_cents;
  }
  return out;
}

// The pure rule, so the tests can pin it: doneDays / missedDays are Sets of YYYY-MM-DD.
// paused = days the kid was on a break or a trip: a due date there is no miss (winter-break mode, 2026-12-09).
function streakFrom(doneDays, missedDays, now = today(), paused = new Set()) {
  let n = 0;
  const first = [...doneDays].sort()[0];
  if (!first) return 0;
  for (let d = now, i = 0; d >= first && i <= LOOKBACK_DAYS; d = addDays(d, -1), i++) {
    if (doneDays.has(d)) n++;
    else if (missedDays.has(d) && d < now && !paused.has(d)) break;
  }
  return n;
}

function streak(kid, now = today()) {
  const since = addDays(now, -LOOKBACK_DAYS);
  const done = new Set(db.prepare("SELECT done_at FROM jobs WHERE claimed_by=? AND state IN ('done','approved','paid') AND done_at IS NOT NULL AND done_at >= ?")
    .all(kid, since + "T00:00:00Z").map((r) => localDate(r.done_at)));
  const missed = new Set();
  for (const r of db.prepare("SELECT due, done_at, state FROM jobs WHERE claimed_by=? AND due IS NOT NULL AND due >= ? AND due < ? AND state <> 'cancelled'").all(kid, since, now)) {
    if (!r.done_at || localDate(r.done_at) > r.due) missed.add(r.due);
  }
  const paused = new Set([...missed].filter((d) => P.pausedOn(kid, d)));
  return { days: streakFrom(done, missed, now, paused), today: done.has(now) };
}

// ---- the goal
function goalOf(kid, now = today()) {
  const g = db.prepare("SELECT * FROM goals WHERE kid=?").get(kid);
  if (!g) return null;
  const from = localDate(g.set_at);
  const saved = db.prepare(`SELECT pay_cents, done_at FROM jobs WHERE claimed_by=? AND ${EARNED} AND done_at >= ?`)
    .all(kid, new Date(Date.parse(from + "T00:00:00Z") - 86400000).toISOString())
    .filter((r) => localDate(r.done_at) >= from).reduce((s, r) => s + r.pay_cents, 0);
  const waiting = db.prepare("SELECT pay_cents, done_at FROM jobs WHERE claimed_by=? AND state='done' AND done_at IS NOT NULL").all(kid)
    .filter((r) => localDate(r.done_at) >= from).reduce((s, r) => s + r.pay_cents, 0);
  return { name: g.name, cents: g.cents, since: from, saved_cents: saved, waiting_cents: waiting, left_cents: Math.max(0, g.cents - saved), reached: saved >= g.cents };
}
function cleanGoal(b) {
  const name = String((b && b.name) || "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);
  if (name.length < 2) fail(400, "Say what you are saving for (2 to 40 letters).");
  const cents = Number(b && b.cents);
  if (!Number.isInteger(cents) || cents < 100 || cents > MAX_GOAL) fail(400, "Pick an amount from $1 to $10,000.");
  return { name, cents };
}
function setGoal(kid, b) {
  const { name, cents } = cleanGoal(b);
  const now = new Date().toISOString();
  db.prepare("INSERT INTO goals (kid, name, cents, set_at, updated_at) VALUES (?,?,?,?,?) ON CONFLICT(kid) DO UPDATE SET name=excluded.name, cents=excluded.cents, updated_at=excluded.updated_at")
    .run(kid, name, cents, now, now);
  S.log("goal_set", { kid, actor: kid, note: name });
  return goalOf(kid);
}
function deleteGoal(kid) {
  if (db.prepare("DELETE FROM goals WHERE kid=?").run(kid).changes) S.log("goal_deleted", { kid, actor: kid });
  return null;
}

const one = (kid, now) => ({ kid, earnings: earnings(kid, now), streak: streak(kid, now), goal: goalOf(kid, now), pause: P.nowFor(kid, now) });
// What a viewer gets: a kid their own, a parent every kid (read-only). The route keeps everyone else out.
function loopFor(v, now = today()) {
  if (v.kid) return { me: one(v.name, now) };
  if (v.adult) return { kids: S.kids().map((k) => one(k, now)) };
  return null;
}

// The "well done" line after a kid finishes a chore: "3-day streak!" and "$4 to go for your Lego set". Counts the job just finished
// (it is waiting for a parent's OK) toward the goal, and says so.
const money = (c) => S.money(c);
function cheerText(kid, choreName, now = today()) {
  const s = streak(kid, now).days;
  const bits = [`Well done: ${choreName} finished!`];
  if (s >= 2) bits.push(`${s}-day streak!`);
  const g = goalOf(kid, now);
  if (g && !g.reached) {
    const left = g.cents - g.saved_cents - g.waiting_cents;
    bits.push(left > 0 ? `${money(left)} to go for your ${g.name}.` : `That's enough for your ${g.name} once it's OK'd!`);
  }
  return bits.join(" ");
}

module.exports = { earnings, streak, streakFrom, weekStart, goalOf, setGoal, deleteGoal, loopFor, cheerText };
