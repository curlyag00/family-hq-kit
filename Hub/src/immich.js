/*
 * immich.js - "Immich has pending ML work", the awake-while check behind the GPU job type "immich-ml" (2026-12-14, docs\infra\immich.md).
 *
 * Immich runs on the N150 (HA add-on, http://10.20.4.59:8181); its face / search / OCR indexing runs on the desktop's graphics card
 * (Immich's machine-learning server, scripts\desktop-gpu\setup-immich-ml.ps1, port 3003). Immich FAILS an ML job when no ML server
 * answers, so while the desktop is away its ML queues are PAUSED (jobs pile up as "waiting" and are kept); when the desktop's ML server
 * answers they are resumed. The check, once a minute from gpu.wakeTick() and on each gpu.idle():
 *   1. ping the desktop's ML server (2 s)
 *   2. pause the ML queues if it did not answer OR someone is using the desktop (gpu.userActive(), "Alex's own use wins"), resume them
 *      otherwise (only the queues that are not already so)
 *   3. true when those queues hold work (waiting, active, delayed or paused) AND the ML server has answered at least once in the last
 *      14 days (so a desktop that was never set up, or was retired, is not woken every night for nothing)
 * A broken check returns false: gpu.js never wakes anyone on an error.
 *
 * Config (env, defaults for the HQ PC): IMMICH_URL, IMMICH_KEY_FILE (scripts\keys\immich-api-key.txt), IMMICH_ML_URL.
 * IMMICH_ML=off, or HUB_PUSH=off (every test and smoke instance), makes the check a no-op that never touches the real Immich.
 * State: <dataDir>/immich-ml.json { last_ml_seen, last_change, paused, why, pending, force_until? }. To start indexing by hand while
 * someone is at the desktop, put "force_until": "<ISO time>" in that file (the check keeps it; it only lifts the "someone is using it" pause).
 */
const fs = require("fs");
const path = require("path");

const ML_QUEUES = ["faceDetection", "facialRecognition", "smartSearch", "duplicateDetection", "ocr"];
const SEEN_DAYS = 14;

function createImmichMl({
  dataDir,
  base = process.env.IMMICH_URL || "http://10.20.4.59:8181",
  keyFile = process.env.IMMICH_KEY_FILE || "C:\\Apps\\scripts\\keys\\immich-api-key.txt",
  mlUrl = process.env.IMMICH_ML_URL || "http://10.20.4.38:3003",
  fetchFn = globalThis.fetch,
  now = Date.now,
  userActive = () => false,                          // gpu.userActive(): someone is at the desktop (Alex's own use wins)
  off = process.env.IMMICH_ML === "off" || process.env.HUB_PUSH === "off",   // a test / smoke instance never touches the real Immich
} = {}) {
  const file = path.join(dataDir, "immich-ml.json");
  const load = () => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {}; } };
  const save = (s) => { try { fs.writeFileSync(file, JSON.stringify(s, null, 2)); } catch { /* best effort */ } };
  let key = null;
  const apiKey = () => (key ??= fs.readFileSync(keyFile, "utf8").trim());

  async function call(method, p, body) {
    const r = await fetchFn(`${base}/api${p}`, {
      method,
      headers: { "x-api-key": apiKey(), ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) throw new Error(`Immich ${method} ${p}: ${r.status}`);
    return r.json();
  }

  async function mlUp() {
    try {
      const r = await fetchFn(`${mlUrl}/ping`, { signal: AbortSignal.timeout(2000) });
      return r.ok;
    } catch { return false; }
  }

  // The check gpu.js calls. Returns true while there is ML work for the desktop.
  async function check() {
    if (off) return false;
    const s = load();
    const up = await mlUp();
    if (up) s.last_ml_seen = new Date(now()).toISOString();
    // force_until (set by hand in immich-ml.json, e.g. Alex: "start the indexing now"): run even while someone is at the desktop
    const forced = !!(s.force_until && now() < Date.parse(s.force_until));
    const busy = up && userActive() && !forced;
    const run = up && !busy;
    const queues = (await call("GET", "/queues")).filter((q) => ML_QUEUES.includes(q.name));
    let pending = 0;
    for (const q of queues) {
      if (q.isPaused === run) {   // paused while it may run, or running while it may not: flip it
        await call("PUT", `/queues/${q.name}`, { isPaused: !run });
        s.last_change = new Date(now()).toISOString();
      }
      const st = q.statistics || {};
      pending += (st.waiting || 0) + (st.active || 0) + (st.delayed || 0) + (st.paused || 0);
    }
    s.paused = !run;
    s.why = run ? (forced && userActive() ? "running on the desktop (started by hand)" : "running on the desktop") : busy ? "someone is using the desktop" : "the desktop's ML server is not answering";
    s.pending = pending;
    save(s);
    const seen = s.last_ml_seen && now() - Date.parse(s.last_ml_seen) < SEEN_DAYS * 864e5;
    return pending > 0 && !!seen;
  }

  const status = () => load();
  return { check, status };
}

module.exports = { createImmichMl, ML_QUEUES };
