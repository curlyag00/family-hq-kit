/*
 * repeat.js - when does a repeating task come round next? Pure.
 *
 * A rule is a small object (stored as JSON on the task):
 *   { type: "daily",       n }                      every n days
 *   { type: "weekdays" }                            Monday to Friday
 *   { type: "weekly",      n, days: [0..6] }        every n weeks on these days (0 = Sunday)
 *   { type: "monthly",     n, day }                 every n months on day 1-31 (a short month uses its last day)
 *   { type: "monthly_last",n, weekday }             every n months on the last <weekday>
 *   { type: "yearly",      month, day }             every year (Feb 29 falls on Feb 28 in common years, and back on the 29th)
 *   { type: "after",       n }                      n days after I finish it
 *
 * nextDue(rule, fromDate, completedOn): `fromDate` is the occurrence's own due date, `completedOn` the day it was finished (or skipped).
 * Everything else repeats on a calendar: the next date is the first one AFTER both, so finishing a daily job five days late gives
 * tomorrow, not a pile of overdue copies, and finishing early never repeats the same date. "after n days" counts from completion.
 * Dates are plain YYYY-MM-DD strings (time.js), so a daylight-saving change cannot move anything.
 */
const T = require("./time");

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const ordinal = (n) => `${n}${["th", "st", "nd", "rd"][(n % 100 > 10 && n % 100 < 14) || n % 10 > 3 ? 0 : n % 10]}`;

function monthIndex(iso) { return +iso.slice(0, 4) * 12 + (+iso.slice(5, 7) - 1); }
function weekStart(iso) { return T.addDays(iso, -T.weekday(iso)); } // the Sunday on or before

function isLastWeekday(iso, wd) {
  return T.weekday(iso) === wd && T.daysInMonth(+iso.slice(0, 4), +iso.slice(5, 7)) - +iso.slice(8, 10) < 7;
}

// Does this rule land on date d, given that `anchor` (the occurrence it grows from) is on the calendar?
function lands(rule, d, anchor) {
  const n = Math.max(1, rule.n || 1);
  const y = +d.slice(0, 4), m = +d.slice(5, 7), day = +d.slice(8, 10);
  switch (rule.type) {
    case "daily": return T.daysBetween(anchor, d) % n === 0;
    case "weekdays": { const w = T.weekday(d); return w >= 1 && w <= 5; }
    case "weekly": {
      const days = rule.days && rule.days.length ? rule.days : [T.weekday(anchor)];
      if (!days.includes(T.weekday(d))) return false;
      return (T.daysBetween(weekStart(anchor), weekStart(d)) / 7) % n === 0;
    }
    case "monthly": return (monthIndex(d) - monthIndex(anchor)) % n === 0 && day === Math.min(rule.day, T.daysInMonth(y, m));
    case "monthly_last": return (monthIndex(d) - monthIndex(anchor)) % n === 0 && isLastWeekday(d, rule.weekday);
    case "yearly": return m === rule.month && day === Math.min(rule.day, T.daysInMonth(y, m));
    default: return false;
  }
}

function nextDue(rule, fromDate, completedOn) {
  if (!rule || !rule.type) return null;
  const done = completedOn || fromDate;
  if (rule.type === "after") return T.addDays(done, Math.max(1, rule.n || 1));
  const base = T.daysBetween(fromDate, done) > 0 ? done : fromDate; // the later of the two
  for (let i = 1; i <= 800; i++) {
    const d = T.addDays(base, i);
    if (lands(rule, d, fromDate)) return d;
  }
  return null;
}

// First date on or after `from` that the rule lands on (used when a repeating task is created without a date).
function firstOnOrAfter(rule, from) {
  if (rule.type === "after") return from;
  if (rule.type === "weekly" || rule.type === "monthly" || rule.type === "monthly_last") {
    // anchor on the day before so a rule that lands today counts today
    for (let i = 0; i <= 800; i++) { const d = T.addDays(from, i); if (lands({ ...rule, n: 1 }, d, d)) return d; }
  }
  for (let i = 0; i <= 800; i++) { const d = T.addDays(from, i); if (lands(rule, d, from)) return d; }
  return from;
}

function describe(rule) {
  if (!rule || !rule.type) return "";
  const n = rule.n || 1;
  const every = (unit) => (n === 1 ? `every ${unit}` : `every ${n} ${unit}s`);
  switch (rule.type) {
    case "daily": return every("day");
    case "weekdays": return "every weekday";
    case "weekly": {
      const days = (rule.days || []).map((d) => DAY_NAMES[d].slice(0, 3));
      return n === 1 ? (days.length ? `every ${days.join(", ")}` : "every week") : `every ${n} weeks${days.length ? ` on ${days.join(", ")}` : ""}`;
    }
    case "monthly": return `${every("month")} on the ${ordinal(rule.day)}`;
    case "monthly_last": return `${every("month")} on the last ${DAY_NAMES[rule.weekday]}`;
    case "yearly": return "every year";
    case "after": return `${n} day${n === 1 ? "" : "s"} after I finish it`;
    default: return "";
  }
}

// Check a rule that came from the browser; returns a clean copy or null.
function normalize(rule) {
  if (!rule || typeof rule !== "object") return null;
  const n = Math.min(52, Math.max(1, Math.floor(Number(rule.n) || 1)));
  const int = (v, lo, hi) => { const x = Math.floor(Number(v)); return x >= lo && x <= hi ? x : null; };
  switch (rule.type) {
    case "daily": return { type: "daily", n };
    case "weekdays": return { type: "weekdays" };
    case "weekly": {
      const days = [...new Set((Array.isArray(rule.days) ? rule.days : []).map((d) => int(d, 0, 6)).filter((d) => d !== null))].sort();
      return { type: "weekly", n, days };
    }
    case "monthly": { const day = int(rule.day, 1, 31); return day ? { type: "monthly", n, day } : null; }
    case "monthly_last": { const weekday = int(rule.weekday, 0, 6); return weekday !== null ? { type: "monthly_last", n, weekday } : null; }
    case "yearly": { const month = int(rule.month, 1, 12), day = int(rule.day, 1, 31); return month && day ? { type: "yearly", month, day } : null; }
    case "after": return { type: "after", n };
    default: return null;
  }
}

module.exports = { nextDue, firstOnOrAfter, describe, normalize, lands, DAY_NAMES };
