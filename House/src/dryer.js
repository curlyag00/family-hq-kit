/*
 * dryer.js - the dryer breathing test, House half (2026-12-12). Smart Home splits the dryer's loads and works out how many minutes each
 * ran past LG's first estimate (SmartHome\src\dryer.js); it serves the kept loads on 127.0.0.1:8819/api/local/dryer to direct local
 * callers only. House keeps the cleaning dates, so the baseline and the drift are decided here:
 *
 *   baseline  the median overrun in the month after the last "Clean dryer vent duct" (any logged kind but skipped); never cleaned =
 *             the first full month of Smart Home's log. Fewer than MIN_LOADS loads in that month: the window runs on until it has them.
 *   current   the median overrun of the loads in the last 30 days that came after the baseline window (MIN_LOADS needed).
 *   drift     current is more than DRIFT_MIN above the baseline -> the task is due now (a Today item through the normal task list;
 *             no push). Logging the task starts a new baseline month, so it stops being due.
 *
 * Pure: drift(feed, cleanedOn, todayIso). The feed polls Smart Home every 30 minutes and keeps the last good answer for 2 days.
 */
const TASK_TITLE = "Clean dryer vent duct";
const DRIFT_MIN = 10;
const CURRENT_DAYS = 30;
const TZ = "America/Chicago";
const smartHomeUrl = () => process.env.SMARTHOME_URL || "http://127.0.0.1:8819";

const localDate = (iso) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(iso));
const utc = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
const addDays = (iso, n) => new Date(utc(iso) + n * 86400000).toISOString().slice(0, 10);
const nextMonth = (iso) => { const y = +iso.slice(0, 4), m = +iso.slice(5, 7); return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`; };
// iso plus one calendar month, clamped (Jan 31 -> Feb 28)
function plusMonth(iso) {
  const y = +iso.slice(0, 4), m = +iso.slice(5, 7), d = +iso.slice(8, 10);
  const ny = m === 12 ? y + 1 : y, nm = m === 12 ? 1 : m + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}
function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
const round1 = (x) => (x == null ? null : Math.round(x * 10) / 10);

// feed: { first_log, min_loads, loads: [{ start, over_min }] } from Smart Home (null = no answer). cleanedOn: YYYY-MM-DD or null.
function drift(feed, cleanedOn, todayIso) {
  const out = { state: "no data", baseline: null, baseline_loads: 0, baseline_from: null, current: null, current_loads: 0, over_by: null, due: false };
  if (!feed || !Array.isArray(feed.loads)) return out;
  const need = Number(feed.min_loads) || 5;
  const loads = feed.loads.filter((l) => l && Number.isFinite(Number(l.over_min)) && l.start)
    .map((l) => ({ day: localDate(l.start), over: Number(l.over_min) })).sort((a, b) => a.day.localeCompare(b.day));
  let from;
  if (cleanedOn) from = cleanedOn;
  else if (feed.first_log) { const f = localDate(feed.first_log); from = f.slice(8) === "01" ? f : nextMonth(f); }
  else return out;
  out.baseline_from = from;
  const after = loads.filter((l) => l.day >= from);
  let base = after.filter((l) => l.day < plusMonth(from));
  if (base.length < need) base = after.slice(0, need);   // a quiet month: run on until there are enough loads
  out.baseline_loads = base.length;
  if (base.length < need) { out.state = "learning"; return out; }
  out.baseline = round1(median(base.map((l) => l.over)));
  const baseEnd = base[base.length - 1].day, monthEnd = plusMonth(from);
  const since = addDays(todayIso, -(CURRENT_DAYS - 1));
  const cur = after.filter((l) => l.day >= since && l.day <= todayIso && (l.day >= monthEnd && l.day > baseEnd));
  out.current_loads = cur.length;
  if (cur.length < need) { out.state = "learning"; return out; }
  out.current = round1(median(cur.map((l) => l.over)));
  out.over_by = round1(out.current - out.baseline);
  out.due = out.over_by > DRIFT_MIN;
  out.state = out.due ? "drift" : "ok";
  return out;
}

// One plain sentence for the task's Today item and the Upkeep list.
const sentence = (d) => `The dryer is running ${Math.round(d.over_by)} min longer per load than after its last cleaning (median of ${d.current_loads} loads in the last ${CURRENT_DAYS} days): the vent may be clogging.`;

function createFeed({ url, fetchImpl, now = Date.now, staleMs = 2 * 86400e3, timeoutMs = 4000 } = {}) {
  let last = null, at = 0, lastError = null;
  return {
    async refresh() {
      const f = fetchImpl || (typeof fetch === "function" ? fetch : null);
      if (!f) return false;
      try {
        const r = await f(`${url || smartHomeUrl()}/api/local/dryer`, { signal: AbortSignal.timeout(timeoutMs) });
        if (!r.ok) throw new Error(`Smart Home answered ${r.status}`);
        const body = await r.json();
        if (!body || !Array.isArray(body.loads)) throw new Error("no loads");
        last = { first_log: body.first_log || null, min_loads: Number(body.min_loads) || 5, loads: body.loads.slice(0, 2000) };
        at = now(); lastError = null;
        return true;
      } catch (e) { lastError = String(e && e.message || e).slice(0, 120); return false; }
    },
    get: () => (at && now() - at <= staleMs ? last : null),
    set(v) { last = v; at = v ? now() : 0; },   // tests
    health: () => ({ last_ok: at ? new Date(at).toISOString() : null, error: lastError }),
  };
}

module.exports = { TASK_TITLE, DRIFT_MIN, CURRENT_DAYS, drift, sentence, createFeed, plusMonth };
