/*
 * weather.js - the ONE weather module for the family apps (INT-5, 2026-11-05). Extracted faithfully from the copies that existed:
 *   - NWS alerts by point + the severe filter      <- Dashboard\lib\alerts.js, Grammy\src\alerts.js, AroundTown\src\sources.js (nwsAlerts)
 *   - NWS forecast freeze / heavy-rain window      <- House\src\weather.js (HS-5)
 *   - Open-Meteo forecast, climate and geocoding   <- Trips\src\weather.js
 * Every network call takes an injected `fetchImpl` (tests never touch the network), has a timeout, and fails soft: a source that is down
 * means "no answer", never an exception on a page. The house coordinates live in access\home.json (access\home.js); Grammy shows
 * Alex's parents' weather and passes its own point.
 *
 * Nothing here is a service and nothing is stored on disk: the "last good" answers are in memory, with a TTL.
 */
const NWS = "https://api.weather.gov";

// NWS asks for an identifying User-Agent: name the app and the family site, never a person.
const userAgent = (app) => `${app} (family apps; apps.family.example)`;

// ---------------------------------------------------------------- NWS alerts
const SEVERE = new Set(["Severe", "Extreme"]);
const KINDS = ["Tornado", "Severe Thunderstorm", "Flash Flood"];

// 'warning' (happening / imminent) | 'watch' (conditions are right) | null (not for a wall display or a banner)
function levelOf(event) {
  const e = String(event || "");
  if (!KINDS.some((k) => e.startsWith(k))) return null;
  if (/ Warning$/.test(e)) return "warning";
  if (/ Watch$/.test(e)) return "watch";
  return null;
}

// features: api.weather.gov /alerts/active GeoJSON features. Tornado / severe thunderstorm / flash flood WATCHES and WARNINGS only,
// Actual (not tests), not cancelled, severe or extreme, not over. Warnings first, then soonest to end.
// opts: { dedupe: true } keeps one alert per event name; { limit: n } caps the list.
function filterSevere(features, now = Date.now(), { dedupe = false, limit = 0 } = {}) {
  const out = [];
  for (const f of Array.isArray(features) ? features : []) {
    const p = (f && f.properties) || {};
    const level = levelOf(p.event);
    if (!level) continue;
    if (p.status && p.status !== "Actual") continue;
    if (p.messageType === "Cancel") continue;
    if (!SEVERE.has(p.severity)) continue;
    const endsAt = Date.parse(p.ends || p.expires || "");
    if (Number.isFinite(endsAt) && endsAt <= now) continue;
    out.push({
      id: p.id || f.id || `${p.event}-${p.sent}`,
      event: p.event,
      level,
      headline: String(p.headline || p.event).slice(0, 200),
      area: String(p.areaDesc || "").slice(0, 120),
      ends: Number.isFinite(endsAt) ? new Date(endsAt).toISOString() : null,
      until: Number.isFinite(endsAt) ? endsAt : null,
    });
  }
  out.sort((a, b) => (a.level === b.level ? (a.until || Infinity) - (b.until || Infinity) : a.level === "warning" ? -1 : 1));
  let list = out;
  if (dedupe) { const seen = new Set(); list = out.filter((x) => (seen.has(x.event) ? false : seen.add(x.event))); }
  return limit > 0 ? list.slice(0, limit) : list;
}

const pointStr = (p) => `${Number(p.lat).toFixed(4)},${Number(p.lng).toFixed(4)}`;

async function getJson(url, { fetchImpl = fetch, ua, timeoutMs = 15000, accept = "application/geo+json" } = {}) {
  const r = await fetchImpl(url, { headers: { "User-Agent": ua || userAgent("familyapps"), Accept: accept }, signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw new Error(`NWS ${r.status}`);
  return r.json();
}

// The raw active-alert features for a point ({lat, lng}). Throws on a bad answer; callers decide what "down" means.
async function fetchAlertFeatures(point, opts = {}) {
  const j = await getJson(`${NWS}/alerts/active?point=${pointStr(point)}`, opts);
  if (!j || !Array.isArray(j.features)) throw new Error("NWS answer had no alert list");
  return j.features;
}

// A small in-memory feed: refresh() on a timer, get() for the current severe alerts (expiry re-checked on every read), status() for a health row.
// The last good answer is kept when a refresh fails, but not longer than ttlMs.
function createAlertsFeed({ point, fetchImpl = fetch, now = Date.now, ua, ttlMs = 6 * 3600e3, filter = {} } = {}) {
  let features = [], fetchedAt = 0, lastError = null;
  async function refresh() {
    try {
      features = await fetchAlertFeatures(point, { fetchImpl, ua });
      fetchedAt = now(); lastError = null;
    } catch (e) { lastError = e.message; }
    return lastError ? { error: lastError } : { ok: true };
  }
  const fresh = () => fetchedAt && now() - fetchedAt <= ttlMs;
  return {
    refresh,
    get: () => (fresh() ? filterSevere(features, now(), filter) : []),
    status: () => ({ ok: !lastError, message: lastError || "OK", fetchedAt, fresh: !!fresh() }),
  };
}

// ---------------------------------------------------------------- NWS forecast: freeze and heavy rain (House, HS-5)
const FREEZE_F = 32;          // a forecast low at or below this inside the window
const HOURS = 48;             // how far ahead counts
const RAIN_POP = 70;          // percent chance of rain for "heavy rain" when the words agree

// periods: NWS /gridpoints forecast periods [{ startTime, endTime, temperature, temperatureUnit, probabilityOfPrecipitation:{value}, shortForecast, detailedForecast }]
function analyseWindow(periods, nowMs = Date.now()) {
  const end = nowMs + HOURS * 3600 * 1000;
  const within = (periods || []).filter((p) => {
    const a = Date.parse(p.startTime), b = Date.parse(p.endTime || p.startTime);
    return Number.isFinite(a) && b > nowMs && a < end;
  });
  let freeze = null, rain = null;
  for (const p of within) {
    const f = p.temperatureUnit === "C" ? p.temperature * 9 / 5 + 32 : Number(p.temperature);
    if (Number.isFinite(f) && f <= FREEZE_F && (!freeze || f < freeze.low)) freeze = { low: Math.round(f), at: p.startTime, name: p.name || null };
    const pop = Number((p.probabilityOfPrecipitation || {}).value);
    const text = `${p.shortForecast || ""} ${p.detailedForecast || ""}`;
    const wet = /rain|showers|thunderstorm|storms/i.test(text);
    const heavy = /heavy rain|\b(?:[1-9]|\d+\.\d+) inch(?:es)? of rain|new rainfall amounts between (?:one|1|two|2|three|3)/i.test(text);
    if (wet && (heavy || (Number.isFinite(pop) && pop >= RAIN_POP)) && (!rain || (pop || 0) > rain.pop)) rain = { pop: Number.isFinite(pop) ? pop : null, at: p.startTime, text: (p.shortForecast || "rain").slice(0, 80), heavy };
  }
  return { freeze, rain };
}

// { lat, lon } are accepted (House's names); lng too. The grid URL is looked up once a day, the forecast refreshes in the background.
function createForecastWatch({ lat, lon, lng, ua, fetchImpl = fetch, now = () => Date.now(), goodForMs = 6 * 3600e3 } = {}) {
  const longitude = lon !== undefined ? lon : lng;
  let gridUrl = null, gridAt = 0, last = null;   // last = { at, freeze, rain }
  const get = (url) => getJson(url, { fetchImpl, ua, timeoutMs: 8000 });
  async function refresh() {
    try {
      if (!gridUrl || now() - gridAt > 24 * 3600 * 1000) {
        const pt = await get(`${NWS}/points/${Number(lat).toFixed(4)},${Number(longitude).toFixed(4)}`);
        gridUrl = pt && pt.properties && pt.properties.forecast;
        if (!gridUrl) throw new Error("no forecast url");
        gridAt = now();
      }
      const fc = await get(gridUrl);
      const periods = (fc && fc.properties && fc.properties.periods) || [];
      last = { at: now(), ...analyseWindow(periods, now()) };
      return last;
    } catch (e) {
      if (last && now() - last.at > goodForMs) last = null;
      return { error: e.message };
    }
  }
  // The latest good answer, or null. Re-checked against the clock: a freeze that has passed is not reported.
  function current() {
    if (!last || now() - last.at > goodForMs) return null;
    const t = now();
    return { at: last.at, freeze: last.freeze && Date.parse(last.freeze.at) + 12 * 3600 * 1000 > t ? last.freeze : null, rain: last.rain && Date.parse(last.rain.at) + 12 * 3600 * 1000 > t ? last.rain : null };
  }
  function start(everyMs = 30 * 60 * 1000) {
    setTimeout(() => refresh(), 5000).unref();
    setInterval(() => refresh(), everyMs).unref();
  }
  return { refresh, current, start };
}

// ---------------------------------------------------------------- Open-Meteo (Trips): forecast for trip days, climate beyond 15 days, geocoding
const FORECAST = "https://api.open-meteo.com/v1/forecast";
const GEOCODE = "https://geocoding-api.open-meteo.com/v1/search";
const CLIMATE = "https://climate-api.open-meteo.com/v1/climate";
const WINDOW_DAYS = 15;

// Same behaviour as Trips' module: a failure parks the source for 5 minutes (a slow Open-Meteo must not slow every page load), results are
// cached for 3 hours (forecast) / 24 hours (climate), a place name is remembered forever including "not found".
function createOpenMeteo({ fetchImpl = (...a) => fetch(...a), now = () => Date.now(), timeoutMs = 4000 } = {}) {
  const TTL = 3 * 3600e3, DOWN_FOR = 5 * 60e3;
  let downUntil = 0;
  const geo = new Map(), cache = new Map(), climateCache = new Map();
  const reset = () => { cache.clear(); geo.clear(); climateCache.clear(); downUntil = 0; };
  async function json(url) {
    const r = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) throw new Error(`weather ${r.status}`);
    return r.json();
  }
  async function geocode(place) {
    const name = String(place || "").split(",")[0].trim();
    if (name.length < 2) return null;
    if (geo.has(name.toLowerCase())) return geo.get(name.toLowerCase());
    const j = await json(`${GEOCODE}?name=${encodeURIComponent(name)}&count=1&language=en&format=json`);
    const p = j.results && j.results[0];
    const at = p && Number.isFinite(p.latitude) && Number.isFinite(p.longitude) ? { lat: p.latitude, lng: p.longitude } : null;
    geo.set(name.toLowerCase(), at);
    return at;
  }
  // -> Map date -> { hi, lo, rain } for the dates inside the window, or an empty Map.
  async function forecast({ lat, lng, place }, dates, today, daysBetween) {
    const wanted = dates.filter((d) => d >= today && daysBetween(today, d) <= WINDOW_DAYS);
    if (!wanted.length || now() < downUntil) return new Map();
    try {
      let at = Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
      if (!at) at = await geocode(place);
      if (!at) return new Map();
      const key = `${at.lat.toFixed(2)},${at.lng.toFixed(2)},${wanted[0]},${wanted.at(-1)}`;
      const hit = cache.get(key);
      if (hit && now() - hit.at < TTL) return hit.map;
      const j = await json(`${FORECAST}?latitude=${at.lat.toFixed(3)}&longitude=${at.lng.toFixed(3)}&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&temperature_unit=fahrenheit&timezone=auto&start_date=${wanted[0]}&end_date=${wanted.at(-1)}`);
      const d = j.daily || {};
      const map = new Map();
      (d.time || []).forEach((date, i) => {
        const n = (v) => (Number.isFinite(v) ? Math.round(v) : null);
        map.set(date, { hi: n(d.temperature_2m_max && d.temperature_2m_max[i]), lo: n(d.temperature_2m_min && d.temperature_2m_min[i]), rain: n(d.precipitation_probability_max && d.precipitation_probability_max[i]) });
      });
      cache.set(key, { at: now(), map });
      return map;
    } catch {
      downUntil = now() + DOWN_FOR;
      return new Map();
    }
  }
  // A place name or coordinates -> { lat, lng } or null. Never throws.
  async function locate({ lat, lng, place }) {
    if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
    if (now() < downUntil) return null;
    try { return await geocode(place); } catch { downUntil = now() + DOWN_FOR; return null; }
  }
  // "Typical weather" beyond the 15-day forecast: Open-Meteo's climate model (a model of a likely year, not a forecast; label it "typical").
  // -> [{ date, hi, lo, mm }] or [].
  async function climate({ lat, lng, place }, dates) {
    const wanted = [...dates].sort().slice(0, 16);
    if (!wanted.length || now() < downUntil) return [];
    try {
      const at = await locate({ lat, lng, place });
      if (!at) return [];
      const key = `${at.lat.toFixed(2)},${at.lng.toFixed(2)},${wanted[0]},${wanted.at(-1)}`;
      const hit = climateCache.get(key);
      if (hit && now() - hit.at < 24 * 3600e3) return hit.rows;
      const j = await json(`${CLIMATE}?latitude=${at.lat.toFixed(3)}&longitude=${at.lng.toFixed(3)}&start_date=${wanted[0]}&end_date=${wanted.at(-1)}&models=MRI_AGCM3_2_S&daily=temperature_2m_max,temperature_2m_min,precipitation_sum&temperature_unit=fahrenheit&timezone=auto`);
      const d = j.daily || {};
      const n = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
      const rows = (d.time || []).map((date, i) => ({ date, hi: n(d.temperature_2m_max && d.temperature_2m_max[i]), lo: n(d.temperature_2m_min && d.temperature_2m_min[i]), mm: n(d.precipitation_sum && d.precipitation_sum[i]) }))
        .filter((r) => wanted.includes(r.date) && (r.hi != null || r.lo != null));
      climateCache.set(key, { at: now(), rows });
      return rows;
    } catch {
      downUntil = now() + DOWN_FOR;
      return [];
    }
  }
  return { forecast, locate, climate, geocode, reset };
}

module.exports = {
  NWS, userAgent, getJson,
  levelOf, filterSevere, fetchAlertFeatures, createAlertsFeed,
  FREEZE_F, HOURS, RAIN_POP, analyseWindow, createForecastWatch,
  WINDOW_DAYS, createOpenMeteo,
};
