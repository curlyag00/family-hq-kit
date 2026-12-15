/*
 * family.js - CH2-6 family monthly target + lifetime badges, CH2-7 the parents' fairness view (batch B27, 2026-11-12).
 *
 * "Done" = a job a kid finished (state done, approved or paid; done_at set). Sending a job back clears done_at, so it stops counting.
 * COUNTS ONLY in what a kid sees: the family total, their own count and their own badges. Never another kid's money, and the fairness view
 * (money and passes per kid) is for Alex and Sam only (the route checks).
 */
const { db } = require("./db");
const { today, localDate } = require("./time");
const S = require("./store");

const fail = (status, message) => { throw new S.HttpError(status, message); };
const DONE = "state IN ('done','approved','paid') AND done_at IS NOT NULL";

// ---- the family target for the month
function target(now = today()) {
  const t = db.prepare("SELECT * FROM family_target WHERE id=1").get();
  if (!t) return null;
  const month = now.slice(0, 7);
  const rows = db.prepare(`SELECT claimed_by AS kid, done_at FROM jobs WHERE ${DONE} AND done_at >= ?`).all(new Date(Date.parse(`${month}-01T00:00:00Z`) - 86400000).toISOString())
    .filter((r) => localDate(r.done_at).slice(0, 7) === month);
  const by = Object.fromEntries(S.kids().map((k) => [k, 0]));
  for (const r of rows) if (r.kid in by) by[r.kid]++;
  const done = Object.values(by).reduce((s, n) => s + n, 0);
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { month, goal: t.monthly_jobs, reward: t.reward, done, reached: done >= t.monthly_jobs, days_left: last - Number(now.slice(8, 10)),
    kids: Object.entries(by).map(([kid, n]) => ({ kid, done: n })) };
}
function setTarget(actor, b) {
  if (b.monthly_jobs == null || b.monthly_jobs === "" || b.monthly_jobs === 0) { db.prepare("DELETE FROM family_target WHERE id=1").run(); return null; }
  const n = Number(b.monthly_jobs);
  if (!Number.isInteger(n) || n < 1 || n > 500) fail(400, "Pick 1 to 500 jobs a month.");
  const reward = String(b.reward || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 80);
  if (!reward) fail(400, "Say what the family earns (a pizza night, a day out ...).");
  db.prepare("INSERT INTO family_target (id, monthly_jobs, reward, set_by, set_at) VALUES (1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET monthly_jobs=excluded.monthly_jobs, reward=excluded.reward, set_by=excluded.set_by, set_at=excluded.set_at")
    .run(n, reward, actor, new Date().toISOString());
  return target();
}

// ---- lifetime badges, worked out from the history (nothing stored)
const BADGES = [
  { id: "first", label: "First job", how: "Finish a job", need: 1, count: (s) => s.jobs },
  { id: "ten", label: "10 jobs", how: "Finish 10 jobs", need: 10, count: (s) => s.jobs },
  { id: "twentyfive", label: "25 jobs", how: "Finish 25 jobs", need: 25, count: (s) => s.jobs },
  { id: "fifty", label: "50 jobs", how: "Finish 50 jobs", need: 50, count: (s) => s.jobs },
  { id: "mows", label: "10 mows", how: "Mow 10 times", need: 10, count: (s) => s.mows },
  { id: "allround", label: "All-rounder", how: "Do 5 different chores", need: 5, count: (s) => s.kinds },
  { id: "stepped", label: "Stepped up", how: "Take a job after 2 or more others passed on it", need: 1, count: (s) => s.stepped },
];
function statsFor(kid) {
  const jobs = db.prepare(`SELECT j.id, c.name FROM jobs j JOIN chores c ON c.id=j.chore_id WHERE j.claimed_by=? AND ${DONE.replace(/state|done_at/g, (w) => "j." + w)}`).all(kid);
  // a job this kid took after two or more OTHER kids had passed on it (passes logged before their take)
  const stepped = db.prepare(`SELECT COUNT(*) AS n FROM events t WHERE t.kind='taken' AND t.kid=? AND
      (SELECT COUNT(DISTINCT p.kid) FROM events p WHERE p.job_id=t.job_id AND p.kind IN ('pass','released') AND p.kid<>t.kid AND p.id<t.id) >= 2`).get(kid).n;
  return { jobs: jobs.length, mows: jobs.filter((j) => /^mow\b/i.test(j.name)).length, kinds: new Set(jobs.map((j) => j.name.toLowerCase())).size, stepped };
}
function badges(kid) {
  const s = statsFor(kid);
  return BADGES.map((b) => { const have = b.count(s); return { id: b.id, label: b.label, how: b.how, earned: have >= b.need, have: Math.min(have, b.need), need: b.need }; });
}

// What a viewer gets: a kid the family total, their own count and their own badges; a parent every kid.
function familyFor(v) {
  const t = target();
  if (v.adult) return { target: t, badges: S.kids().map((k) => ({ kid: k, badges: badges(k) })) };
  const mine = t ? t.kids.find((k) => k.kid === v.name) : null;
  return { target: t ? { month: t.month, goal: t.goal, reward: t.reward, done: t.done, reached: t.reached, days_left: t.days_left, mine: mine ? mine.done : 0 } : null,
    badges: [{ kid: v.name, badges: badges(v.name) }] };
}

// ---- CH2-7: fairness, parents only. Per month (newest first): each kid's finished jobs, earned cents (finished jobs' pay, approved or not
// yet) and passes; per chore over the same window: how often it was passed and how many jobs EVERY kid passed on.
function fairness(months = 6, now = today()) {
  months = Math.max(1, Math.min(24, Number(months) || 6));
  const [y, m] = now.slice(0, 7).split("-").map(Number);
  const list = Array.from({ length: months }, (_, i) => { const d = new Date(Date.UTC(y, m - 1 - i, 1)); return d.toISOString().slice(0, 7); });
  const from = new Date(Date.parse(`${list[list.length - 1]}-01T00:00:00Z`) - 86400000).toISOString();
  const kids = S.kids();
  const cell = () => Object.fromEntries(kids.map((k) => [k, { kid: k, jobs: 0, cents: 0, passes: 0 }]));
  const grid = Object.fromEntries(list.map((mo) => [mo, cell()]));
  for (const j of db.prepare(`SELECT claimed_by, pay_cents, done_at FROM jobs WHERE ${DONE} AND done_at >= ?`).all(from)) {
    const c = (grid[localDate(j.done_at).slice(0, 7)] || {})[j.claimed_by];
    if (c) { c.jobs++; c.cents += j.pay_cents; }
  }
  for (const e of db.prepare("SELECT kid, at FROM events WHERE kind IN ('pass','released') AND at >= ?").all(from)) {
    const c = (grid[localDate(e.at).slice(0, 7)] || {})[e.kid];
    if (c) c.passes++;
  }
  const chores = db.prepare(`SELECT c.name, j.id FROM jobs j JOIN chores c ON c.id=j.chore_id WHERE j.posted_at >= ?`).all(from);
  const by = new Map();
  for (const r of chores) {
    if (!by.has(r.name)) by.set(r.name, { name: r.name, posted: 0, passes: 0, passed_by_all: 0 });
    const x = by.get(r.name);
    const who = db.prepare("SELECT kid FROM events WHERE job_id=? AND kind IN ('pass','released')").all(r.id).map((e) => e.kid);
    x.posted++; x.passes += who.length;
    if (kids.length && kids.every((k) => who.includes(k))) x.passed_by_all++;
  }
  const choreRows = [...by.values()].filter((x) => x.passes).map((x) => ({ ...x, passes_per_job: Math.round((x.passes / x.posted) * 10) / 10 }))
    .sort((a, b) => b.passes_per_job - a.passes_per_job || b.passed_by_all - a.passed_by_all).slice(0, 10);
  const totals = cell();
  for (const mo of list) for (const k of kids) { totals[k].jobs += grid[mo][k].jobs; totals[k].cents += grid[mo][k].cents; totals[k].passes += grid[mo][k].passes; }
  return { months: list.map((mo) => ({ month: mo, kids: Object.values(grid[mo]) })), totals: Object.values(totals), chores: choreRows };
}

module.exports = { target, setTarget, badges, familyFor, fairness, BADGES };
