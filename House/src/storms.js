/*
 * storms.js - HS2-7 (2026-11-13): an active tornado warning, or a severe thunderstorm warning that mentions hail, at the house becomes a Today SUGGESTION
 * ("check the roof and gutters, photograph any damage for insurance"). Nothing here changes a task or a date.
 *
 * It reads the NWS active alerts for the house itself (family-core\weather.js `fetchAlertFeatures`, unchanged and shared with the other apps) and does
 * its own filtering, because the shared `filterSevere` drops the alert text where "hail" appears. Warnings only (not watches), Actual (not tests),
 * not cancelled, not over. A severe thunderstorm warning with no mention of hail is left alone: those are too common to be worth a Today line.
 * Pure parts: stormAlerts(features, now), toItems(alerts, today). The feed keeps the last good answer for 3 hours and never throws.
 */
const W = require("../../family-core/weather");

const UA = "ParkerFamilyHouse/1.0 (home upkeep reminders; apps.family.example)";

function stormAlerts(features, now = Date.now()) {
  const out = [];
  for (const f of Array.isArray(features) ? features : []) {
    const p = (f && f.properties) || {};
    const event = String(p.event || "");
    if (!/ Warning$/.test(event)) continue;
    const tornado = /^Tornado/.test(event), thunder = /^Severe Thunderstorm/.test(event);
    // I2-7 (house half, 2026-11-13): winter storms / ice / blizzard and extreme heat warnings too (warnings only, like the rest).
    const winter = /^(Winter Storm|Ice Storm|Blizzard)/.test(event), heat = /^(Excessive|Extreme) Heat/.test(event);
    if (!tornado && !thunder && !winter && !heat) continue;
    if (p.status && p.status !== "Actual") continue;
    if (p.messageType === "Cancel") continue;
    const ends = Date.parse(p.ends || p.expires || "");
    if (Number.isFinite(ends) && ends <= now) continue;
    const text = `${p.headline || ""} ${p.description || ""}`;
    const hail = /\bhail\b/i.test(text);
    if (thunder && !hail) continue;
    out.push({ id: String(p.id || f.id || `${event}-${p.sent}`).slice(-60), event, tornado, hail, winter, heat, area: String(p.areaDesc || "").slice(0, 100), ends: Number.isFinite(ends) ? new Date(ends).toISOString() : null });
  }
  return out;
}

const toItems = (alerts, today) => alerts.map((a) => {
  const until = a.ends ? new Date(a.ends).toLocaleTimeString("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" }) : null;
  return {
    id: `storm-${a.id.replace(/[^A-Za-z0-9]+/g, "-").slice(-40)}`,
    title: a.tornado ? "Tornado warning for the house" : a.winter ? `${a.event} for the house` : a.heat ? `${a.event} for the house` : "Severe storm warning with hail",
    detail: a.winter ? `${until ? `In effect until ${until}. ` : ""}Before it hits: bring in pets and plants, and know where the main water shut-off is. After it passes: look for burst pipes and a sagging roof or gutters.`
      : a.heat ? `${until ? `In effect until ${until}. ` : ""}The A/C will run hard: check the HVAC filter now, keep the thermostat steady rather than setting it very low, and check on pets, the garage and anyone without cooling.`
      : `${a.tornado ? "Take shelter first. " : ""}${until ? `In effect until ${until}. ` : ""}After it passes: check the roof, gutters, siding and windows, and photograph any damage (date-stamped) for insurance before anything is moved.`,
    due: today, tone: a.tornado || a.hail ? "bad" : "warn", link: "/", standing: true,
  };
});

function createStormFeed({ point, fetchImpl = fetch, now = Date.now, staleMs = 3 * 3600e3 } = {}) {
  let features = [], at = 0;
  return {
    async refresh() {
      try { features = await W.fetchAlertFeatures(point, { fetchImpl, ua: UA }); at = now(); return { ok: true }; }
      catch (e) { return { error: e.message }; }
    },
    get: () => (at && now() - at <= staleMs ? stormAlerts(features, now()) : []),
  };
}

module.exports = { stormAlerts, toItems, createStormFeed };
