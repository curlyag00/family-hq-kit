/*
 * schedule.js - pure date math for upkeep tasks. No DB access, so it is
 * unit-tested directly (test/schedule.test.js).
 *
 * Dates are ISO "YYYY-MM-DD" strings in the household's time zone. All math is
 * done on UTC midnights so DST never shifts a day.
 */
const TZ = "America/Chicago";
const SOON_DAYS = 14;

function today(now = new Date()) {
  // en-CA formats as YYYY-MM-DD
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(now);
}

function toUTC(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

function fromUTC(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function daysBetween(a, b) {
  return Math.round((toUTC(b) - toUTC(a)) / 86400000);
}

function addDays(iso, n) {
  return fromUTC(toUTC(iso) + n * 86400000);
}

// Month math clamps to the last day of the target month: Jan 31 + 1 month is
// Feb 28/29, not Mar 3.
function addMonths(iso, n) {
  const [y, m, d] = iso.split("-").map(Number);
  const total = y * 12 + (m - 1) + n;
  const ty = Math.floor(total / 12);
  const tm = total % 12;
  const lastDay = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  return fromUTC(Date.UTC(ty, tm, Math.min(d, lastDay)));
}

function nextDue(lastDone, everyN, unit) {
  if (!lastDone) return null;
  switch (unit) {
    case "day": return addDays(lastDone, everyN);
    case "week": return addDays(lastDone, everyN * 7);
    case "month": return addMonths(lastDone, everyN);
    case "year": return addMonths(lastDone, everyN * 12);
    default: throw new Error(`bad unit ${unit}`);
  }
}

// ---- HS-3: seasons. A window is two months (1-12); it may wrap the new year (11 to 2 = Nov, Dec, Jan, Feb). Both null = year-round.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const hasSeason = (task) => Number.isInteger(task.season_from) && Number.isInteger(task.season_to);
const monthOf = (iso) => Number(iso.slice(5, 7));
function inSeason(iso, from, to) {
  const m = monthOf(iso);
  return from <= to ? m >= from && m <= to : m >= from || m <= to;
}
// The first day on or after `iso` that is inside the window: `iso` itself if it already is, else the 1st of the opening month.
function seasonStart(iso, from, to) {
  if (inSeason(iso, from, to)) return iso;
  const y = Number(iso.slice(0, 4));
  const pad = String(from).padStart(2, "0");
  const thisYear = `${y}-${pad}-01`;
  return thisYear >= iso ? thisYear : `${y + 1}-${pad}-01`;
}
const seasonLabel = (task) => (hasSeason(task) ? (task.season_from === task.season_to ? MONTHS[task.season_from - 1] : `${MONTHS[task.season_from - 1]} to ${MONTHS[task.season_to - 1]}`) : null);

/*
 * status of one task:
 *   unstarted - never logged, so there is no honest due date
 *   waiting   - HS-3: out of its season and the season is more than SOON_DAYS away (never overdue)
 *   snoozed   - snooze_until is in the future
 *   overdue   - next due is before today
 *   soon      - due within SOON_DAYS
 *   ok
 */
function taskStatus(task, lastDone, todayIso = today()) {
  let due = nextDue(lastDone, task.every_n, task.every_unit);
  const out = { last_done: lastDone || null, next_due: due, days_left: null, status: "ok", season: seasonLabel(task) };
  if (!due) {
    out.status = "unstarted";
    return out;
  }
  const seasonal = hasSeason(task);
  let waiting = false;
  if (seasonal) {
    // A due date that falls out of season moves to the day the season opens. Out of season right now, a task is never overdue: it is
    // "waiting" for the opening (or "soon" once that is within SOON_DAYS). A season missed entirely waits for the next one.
    due = seasonStart(due, task.season_from, task.season_to);
    waiting = !inSeason(todayIso, task.season_from, task.season_to);
    if (waiting && due < todayIso) due = seasonStart(todayIso, task.season_from, task.season_to);
    out.next_due = due;
  }
  out.days_left = daysBetween(todayIso, due);
  if (task.snooze_until && task.snooze_until > todayIso) out.status = "snoozed";
  else if (waiting) out.status = out.days_left <= SOON_DAYS ? "soon" : "waiting";
  else if (out.days_left < 0) out.status = "overdue";
  else if (out.days_left <= SOON_DAYS) out.status = "soon";
  return out;
}

function everyLabel(n, unit) {
  return n === 1 ? `every ${unit}` : `every ${n} ${unit}s`;
}

module.exports = { TZ, SOON_DAYS, MONTHS, hasSeason, inSeason, seasonStart, seasonLabel, today, addDays, addMonths, daysBetween, nextDue, taskStatus, everyLabel };
