/*
 * cgyear.js - the Camp Gladiator days of one person's year, for "Print the year" (2026-12-12, overnight queue). Pure, no I/O.
 *
 * 2026: every scheduled class day (Mon / Tue / Thu by default) counts as attended unless a trip the person travels on covers it, or the
 * person unticked it on the "CG days this year" list (Ride for Alex, Run for Sam). A trip day can be ticked back (class before the
 * drive). From 2027 the days a watch saw (Recomp's detected sessions) take over when the caller passes them; with none passed the
 * schedule is still used. marks = { "2026-03-10": false, "2026-06-04": true }: the person's own ticks, which always win.
 *
 *   const CG = require("../../family-core/cgyear");
 *   const days = CG.list({ year: 2026, weekdays: [0, 1, 3], trips: CG.travelerTrips(state.trips, "Sam"), marks: { "2026-03-10": false } });
 *   // [{ date, attended, trip: "Breckenridge" | null, marked: true | false | null }]
 *   CG.attended(days)   // ["2026-01-01", ...] the dates the plate counts
 *
 * Weekdays are Monday = 0 ... Sunday = 6 (Ride's and Run's convention).
 */
const DETECTED_FROM = 2027;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

const utc = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
const dow = (iso) => (new Date(utc(iso)).getUTCDay() + 6) % 7;   // Monday = 0

/** Every date of `year` (YYYY-MM-DD), in order. */
function daysOf(year) {
  const out = [];
  for (let t = Date.UTC(year, 0, 1); new Date(t).getUTCFullYear() === year; t += 864e5) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** Trips (Trips' /api/state shape) the person travels on: matched by first name, cancelled and idea trips left out. */
function travelerTrips(trips, name) {
  const me = String(name || "").trim().toLowerCase().split(/\s+/)[0];
  if (!me) return [];
  return (Array.isArray(trips) ? trips : []).filter((t) => t && ISO.test(t.start_on || "") && ISO.test(t.end_on || "") && t.end_on >= t.start_on
    && !["cancelled", "idea"].includes(t.status)
    && (Array.isArray(t.travelers) ? t.travelers : []).some((p) => String(p).trim().toLowerCase().split(/\s+/)[0] === me))
    .map((t) => ({ name: String(t.name || "Trip").slice(0, 60), start_on: t.start_on, end_on: t.end_on }));
}

/**
 * The year's class days. weekdays: Mon = 0 list; trips: [{name, start_on, end_on}] already narrowed to the person; marks: the person's
 * own ticks {date: bool}; detected: dates a watch saw a class (used from 2027 when given). -> [{ date, attended, trip, marked }]
 */
function list({ year, weekdays = [0, 1, 3], trips = [], marks = {}, detected = null }) {
  const mark = (d) => (marks && typeof marks[d] === "boolean" ? marks[d] : null);
  const tripOn = (date) => (trips || []).find((t) => date >= t.start_on && date <= t.end_on) || null;
  const fromWatch = year >= DETECTED_FROM && Array.isArray(detected);
  const dates = fromWatch
    ? [...new Set(detected.filter((d) => ISO.test(d) && d.startsWith(`${year}-`)))].sort()
    : daysOf(year).filter((d) => weekdays.includes(dow(d)));
  return dates.map((date) => {
    const trip = fromWatch ? null : tripOn(date);
    const marked = mark(date);
    return { date, attended: marked === null ? !trip : marked, trip: trip ? trip.name : null, marked };
  });
}

const attended = (days) => days.filter((d) => d.attended).map((d) => d.date);

/** Is `date` on the list (so a tick may be saved for it)? */
const onList = (days, date) => days.some((d) => d.date === date);

/** The list for a page: the days plus counts. */
function summary(days) {
  return {
    days,
    counts: { scheduled: days.length, attended: days.filter((d) => d.attended).length, trips: days.filter((d) => d.trip).length, unticked: days.filter((d) => d.marked === false).length },
  };
}

module.exports = { list, attended, summary, onList, travelerTrips, daysOf, dow, DETECTED_FROM };
