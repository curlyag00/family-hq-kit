/*
 * time.js - household-local dates and times (America/Chicago). Identical behaviour to the per-app time.js copies
 * (Vehicles, Chores, Todo): today() is YYYY-MM-DD, nowTime() is HH:MM, daysBetween() works on ISO dates.
 */
const TZ = "America/Chicago";

const partsOf = (now = new Date(), tz = TZ) => {
  const o = {};
  for (const p of new Intl.DateTimeFormat("en-CA", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(now)) o[p.type] = p.value;
  return { date: `${o.year}-${o.month}-${o.day}`, time: `${o.hour}:${o.minute}`, hour: Number(o.hour) };
};

const today = (now = new Date(), tz = TZ) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(now);   // YYYY-MM-DD
const nowTime = (now = new Date(), tz = TZ) => partsOf(now, tz).time;                                           // HH:MM
const localHour = (now = new Date(), tz = TZ) => partsOf(now, tz).hour;                                         // 0-23
// The household-local date of a stored UTC timestamp.
const localDate = (iso, tz = TZ) => today(new Date(iso), tz);

const utc = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
const daysBetween = (a, b) => Math.round((utc(b) - utc(a)) / 86400000);
const addDays = (iso, n) => new Date(utc(iso) + n * 86400000).toISOString().slice(0, 10);
// The coming Sunday as YYYY-MM-DD; the same day if it is already Sunday.
const nextSunday = (from = today()) => addDays(from, (7 - new Date(from + "T12:00:00Z").getUTCDay()) % 7);

module.exports = { TZ, today, nowTime, localHour, localDate, daysBetween, addDays, nextSunday };
