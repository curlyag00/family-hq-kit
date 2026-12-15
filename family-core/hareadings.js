// hareadings.js - Home Assistant sensor readings WITHOUT a Home Assistant token (I2-10, 2026-12-02).
//
// Home Assistant pushes its snapshot to Smart Home every minute (field `readings`, scripts\ha-configuration.yaml); Smart Home
// re-types it and serves it on 127.0.0.1:8819/api/readings to direct local callers only. This module is the one reader:
// it polls that route in the background and hands out one reading with its age, synchronously, so a page handler never waits.
//
//   const ha = require("../../family-core/hareadings").make({ keys: { hottub_temp_f: { max_age_min: 180 } } });
//   ha.start();                                   // only in the live service (tests call `await ha.refresh()` with a mock fetch)
//   ha.get("hottub_temp_f")  ->  { key, value, unit, at, age_minutes, stale, state }
//
// state: "current"     a value within max_age_min
//        "stale"       a value older than that (or with no time): shown as an old reading, never as current
//        "none"        no reading yet (Smart Home down, HA template not deployed, the sensor missing / unavailable)

const DEFAULT_URL = process.env.SMARTHOME_URL || "http://127.0.0.1:8819";

function view(key, r, maxAgeMin, now) {
  if (!r || r.value == null || !Number.isFinite(Number(r.value))) {
    return { key, value: null, unit: r && r.unit ? String(r.unit) : null, at: null, age_minutes: null, stale: false, state: "none" };
  }
  const ms = r.at ? Date.parse(r.at) : NaN;
  const age = Number.isFinite(ms) ? Math.max(0, Math.round((now - ms) / 60000)) : null;
  const stale = age == null || age > maxAgeMin;
  return { key, value: Number(r.value), unit: r.unit ? String(r.unit).slice(0, 8) : null, at: Number.isFinite(ms) ? new Date(ms).toISOString() : null,
    age_minutes: age, stale, state: stale ? "stale" : "current" };
}

// keys: { <key>: { max_age_min } }. fetch / url / intervalMs / timeoutMs are for tests and odd setups.
function make({ keys, fetch: fetchImpl, url = DEFAULT_URL, intervalMs = 120e3, timeoutMs = 4000 } = {}) {
  if (!keys || typeof keys !== "object" || !Object.keys(keys).length) throw new Error("hareadings: keys required");
  for (const [k, v] of Object.entries(keys)) {
    if (!v || !(v.max_age_min > 0)) throw new Error(`hareadings: max_age_min required for ${k}`);
  }
  const last = {};          // key -> the newest reading seen with a value (kept when Smart Home stops answering: it simply ages)
  let timer = null, lastOk = null, lastError = null;

  async function refresh() {
    const f = fetchImpl || (typeof fetch === "function" ? fetch : null);
    if (!f) return false;
    try {
      const r = await f(`${url}/api/readings`, { signal: AbortSignal.timeout(timeoutMs) });
      if (!r.ok) throw new Error(`Smart Home answered ${r.status}`);
      const body = await r.json();
      for (const x of Array.isArray(body && body.readings) ? body.readings : []) {
        if (!x || !Object.prototype.hasOwnProperty.call(keys, x.key)) continue;
        // A null value (sensor unavailable right now) does not wipe the last real one: that one keeps ageing instead.
        if (x.value != null) last[x.key] = { value: x.value, unit: x.unit, at: x.at || null };
        else if (!last[x.key]) last[x.key] = { value: null, unit: x.unit, at: null };
      }
      lastOk = Date.now(); lastError = null;
      return true;
    } catch (e) {
      lastError = String(e && e.message || e).slice(0, 120);
      return false;
    }
  }
  function get(key, now = Date.now()) {
    if (!Object.prototype.hasOwnProperty.call(keys, key)) throw new Error(`hareadings: unknown key ${key}`);
    return view(key, last[key], keys[key].max_age_min, now);
  }
  function start() {
    if (timer) return;
    setTimeout(() => refresh().catch(() => {}), 5e3).unref();
    timer = setInterval(() => refresh().catch(() => {}), intervalMs);
    timer.unref();
  }
  function stop() { if (timer) clearInterval(timer); timer = null; }
  const health = () => ({ last_ok: lastOk ? new Date(lastOk).toISOString() : null, error: lastError });
  return { refresh, get, start, stop, health };
}

module.exports = { make, view };
