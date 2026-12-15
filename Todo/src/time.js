/* time.js - household-local dates (America/Chicago), shared by the server and the backup.
 * All date arithmetic is on plain "YYYY-MM-DD" strings through UTC midnights, so daylight-saving changes can never move a date. */
const TZ = "America/Chicago";
const DEFAULT_DUE_TIME = "18:00"; // a task with a date but no time is "due" then, for the push (assumption A2)

function parts(now = new Date()) {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const o = Object.fromEntries(f.formatToParts(now).map((p) => [p.type, p.value]));
  return { date: `${o.year}-${o.month}-${o.day}`, time: `${o.hour}:${o.minute}` };
}

const today = (now = new Date()) => parts(now).date;
const nowTime = (now = new Date()) => parts(now).time;

const utc = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
const fmt = (ms) => new Date(ms).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((utc(b) - utc(a)) / 86400000);
const addDays = (iso, n) => fmt(utc(iso) + n * 86400000);
const weekday = (iso) => new Date(utc(iso)).getUTCDay(); // 0 = Sunday
const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m is 1-12
const ymd = (y, m, d) => `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

// "YYYY-MM-DD" + "HH:MM" -> minutes on a wall-clock line (good enough to compare two local moments; an hour of DST error is irrelevant here)
const wallMinutes = (date, time) => Math.floor(utc(date) / 60000) + (+time.slice(0, 2)) * 60 + (+time.slice(3, 5));

module.exports = { TZ, DEFAULT_DUE_TIME, today, nowTime, parts, daysBetween, addDays, weekday, daysInMonth, ymd, wallMinutes };
