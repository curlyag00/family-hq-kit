/*
 * airquality.js - HS2-12 (2026-11-13): when the outdoor air has been poor for a day (smoke, dust), a Today SUGGESTION to check the HVAC filter early.
 * Nothing here changes a task or a date. Source: Open-Meteo's air-quality service (free, no key; only the house's rounded coordinates are sent), hourly US AQI.
 * Rule: the average of the last 24 hours is at least 100 ("unhealthy for sensitive groups"), or the worst hour of the last 24 is at least 151. Pure: assess(hours);
 * the feed keeps the last good answer for 6 hours, checks every 2 hours and never throws. The standing item shows once per day, never as overdue.
 */
const UA = "ParkerFamilyHouse/1.0 (home upkeep reminders; apps.family.example)";

function assess(values) {
  const v = (Array.isArray(values) ? values : []).map(Number).filter((x) => Number.isFinite(x) && x >= 0);
  if (v.length < 12) return null;                       // too little data to say anything
  const last = v.slice(-24);
  const avg = Math.round(last.reduce((s, x) => s + x, 0) / last.length), worst = Math.max(...last);
  return avg >= 100 || worst >= 151 ? { avg, worst } : null;
}

const toItems = (a, today) => (a ? [{
  id: "air-quality-filter",
  title: "Poor outdoor air: check the HVAC filter",
  detail: `The air outside averaged AQI ${a.avg} over the last day (worst hour ${a.worst}). A filter loaded with smoke or dust may need changing earlier than its schedule. Suggestion only: nothing was changed.`,
  due: today, tone: "", link: "/", standing: true,
}] : []);

function createFeed({ lat, lng, fetchImpl = fetch, now = Date.now, staleMs = 6 * 3600e3 } = {}) {
  let result = null, at = 0;
  return {
    async refresh() {
      try {
        const url = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${Number(lat).toFixed(2)}&longitude=${Number(lng).toFixed(2)}&hourly=us_aqi&past_days=1&forecast_days=1&timezone=UTC`;
        const r = await fetchImpl(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(6000) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const j = await r.json(), t = (j.hourly && j.hourly.time) || [], a = (j.hourly && j.hourly.us_aqi) || [];
        const cut = new Date(now()).toISOString().slice(0, 13);          // only hours that have happened (UTC "YYYY-MM-DDTHH")
        result = assess(a.filter((_, i) => String(t[i] || "").slice(0, 13) <= cut));
        at = now();
        return { ok: true };
      } catch (e) { return { error: e.message }; }
    },
    get: () => (at && now() - at <= staleMs ? result : null),
  };
}

module.exports = { assess, toItems, createFeed };
