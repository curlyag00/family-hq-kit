/*
 * wbgt.js - heat stress for outdoor exercise (2026-11-27, Ride / Tracks / Run). Wet-bulb globe temperature (WBGT) counts sun and wind,
 * which heat index ignores (heat index is "in the shade, standing still"). Alex chose WBGT over heat index.
 *
 * Estimate: Ono & Tonouchi (2014), the outdoor formula Japan's Ministry of the Environment uses for its public WBGT forecasts:
 *   WBGT(C) = 0.735 Ta + 0.0374 RH + 0.00292 Ta RH + 7.619 SR - 4.557 SR^2 - 0.0572 WS - 4.064
 *   Ta air temperature C, RH %, SR global solar radiation kW/m2, WS wind m/s. Good to about +-1 C against measured WBGT in sun.
 * Weather: Open-Meteo hourly (free, no key; forecast endpoint with past_days for the last ~3 months, archive before that).
 * Every network call takes fetchImpl and a timeout and fails soft (null), like weather.js.
 */
const cToF = (c) => (c * 9) / 5 + 32;

function wbgtC({ tC, rh, srWm2 = 0, wsMs = 0 }) {
  if (![tC, rh].every(Number.isFinite)) return null;
  const sr = Math.max(0, Number(srWm2) || 0) / 1000;
  const ws = Math.max(0, Number(wsMs) || 0);
  return 0.735 * tC + 0.0374 * rh + 0.00292 * tC * rh + 7.619 * sr - 4.557 * sr * sr - 0.0572 * ws - 4.064;
}
const wbgtF = (o) => { const c = wbgtC(o); return c === null ? null : cToF(c); };

// Bands in F, after the Texas high-school (UIL) heat policy. Defaults, not medical advice; apps may pass their own.
const BANDS = [
  { below: 82, key: "ok", label: "Fine", advice: "" },
  { below: 87, key: "caution", label: "Warm", advice: "Drink every 15-20 minutes; easy days stay easy." },
  { below: 90, key: "high", label: "Hot", advice: "Cut hard efforts short; ride or run early." },
  { below: Infinity, key: "extreme", label: "Too hot", advice: "No hard efforts. Go at dawn or move it indoors." },
];
function band(f, bands = BANDS) {
  if (!Number.isFinite(f)) return null;
  return bands.find((b) => f < b.below);
}

const DIRS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
const compass = (deg) => (Number.isFinite(deg) ? DIRS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16] : null);

const HOURLY = "temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m,shortwave_radiation";

// Hours from Open-Meteo as [{ time: "YYYY-MM-DDTHH:00" (local), tF, rh, windMph, gustMph, windDir, wbgtF }]
function shape(j) {
  const h = j && j.hourly;
  if (!h || !Array.isArray(h.time)) return [];
  return h.time.map((time, i) => {
    const tC = h.temperature_2m[i], rh = h.relative_humidity_2m[i], ws = h.wind_speed_10m[i], sr = h.shortwave_radiation[i];
    return {
      time, tF: Number.isFinite(tC) ? Math.round(cToF(tC)) : null, rh, windMph: Number.isFinite(ws) ? Math.round(ws * 2.23694) : null,
      gustMph: Number.isFinite(h.wind_gusts_10m[i]) ? Math.round(h.wind_gusts_10m[i] * 2.23694) : null, windDir: h.wind_direction_10m[i],
      wbgtF: (() => { const f = wbgtF({ tC, rh, srWm2: sr, wsMs: ws }); return f === null ? null : Math.round(f); })(),
    };
  });
}

/**
 * Hourly weather for a point and a local date range (YYYY-MM-DD). Picks the forecast endpoint (past_days up to 92 + up to 16 days
 * ahead) or the archive for older dates. Returns [] on any failure.
 */
async function hourly({ lat, lon, from, to, tz = "America/Chicago", fetchImpl = fetch, timeoutMs = 8000, now = Date.now() }) {
  const day = 864e5;
  const fromMs = Date.parse(from + "T00:00:00Z"), toMs = Date.parse(to + "T00:00:00Z");
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return [];
  const pastDays = Math.ceil((now - fromMs) / day) + 1;
  const common = `latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}&hourly=${HOURLY}&wind_speed_unit=ms&timezone=${encodeURIComponent(tz)}`;
  const url = pastDays > 90
    ? `https://archive-api.open-meteo.com/v1/archive?${common}&start_date=${from}&end_date=${to}`
    : `https://api.open-meteo.com/v1/forecast?${common}&past_days=${Math.max(0, Math.min(92, pastDays))}&forecast_days=${Math.max(1, Math.min(16, Math.ceil((toMs - now) / day) + 2))}`;
  try {
    const r = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), headers: { "User-Agent": "family apps (apps.family.example)" } });
    if (!r.ok) return [];
    return shape(await r.json()).filter((x) => x.time.slice(0, 10) >= from && x.time.slice(0, 10) <= to);
  } catch { return []; }
}

module.exports = { wbgtC, wbgtF, band, BANDS, compass, hourly, shape, cToF };
