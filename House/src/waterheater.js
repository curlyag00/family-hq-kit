/*
 * waterheater.js - the water heater's burner recovery, House half (2026-12-13). Smart Home logs the burner and decides (SmartHome\src\waterheater.js,
 * served on 127.0.0.1:8819/api/local/waterheater to direct local callers only). Here two tasks go due NOW when it says so: "Flush water heater tank"
 * (recovery 15%+ slower than the baseline) and "Have the water heater burner looked at" (30%+ jump within a week). Tasks only, no push.
 * Logging a task does not silence it while the numbers stay bad, but a task that is already overdue or snoozed is left alone. Same feed shape as dryer.js.
 */
const FLUSH_TITLE = "Flush water heater tank";
const BURNER_TITLE = "Have the water heater burner looked at";
const smartHomeUrl = () => process.env.SMARTHOME_URL || "http://127.0.0.1:8819";

// feed (null = no answer) + a task title -> the reason sentence when that task is due now, else null
function reason(feed, title) {
  if (!feed) return null;
  const t = String(title || "").trim().toLowerCase();
  if (t === FLUSH_TITLE.toLowerCase() && feed.flush_due && feed.text_flush) return feed.text_flush;
  if (t === BURNER_TITLE.toLowerCase() && feed.burner_due && feed.text_burner) return feed.text_burner;
  return null;
}

function createFeed({ url, fetchImpl, now = Date.now, staleMs = 2 * 86400e3, timeoutMs = 4000 } = {}) {
  let last = null, at = 0, lastError = null;
  return {
    async refresh() {
      const f = fetchImpl || (typeof fetch === "function" ? fetch : null);
      if (!f) return false;
      try {
        const r = await f(`${url || smartHomeUrl()}/api/local/waterheater`, { signal: AbortSignal.timeout(timeoutMs) });
        if (!r.ok) throw new Error(`Smart Home answered ${r.status}`);
        const b = await r.json();
        if (!b || typeof b.state !== "string") throw new Error("no state");
        last = { state: b.state.slice(0, 20), flush_due: b.flush_due === true, burner_due: b.burner_due === true,
          text_flush: typeof b.text_flush === "string" ? b.text_flush.slice(0, 300) : null, text_burner: typeof b.text_burner === "string" ? b.text_burner.slice(0, 300) : null };
        at = now(); lastError = null;
        return true;
      } catch (e) { lastError = String(e && e.message || e).slice(0, 120); return false; }
    },
    get: () => (at && now() - at <= staleMs ? last : null),
    set(v) { last = v; at = v ? now() : 0; },
    health: () => ({ last_ok: at ? new Date(at).toISOString() : null, error: lastError }),
  };
}

module.exports = { FLUSH_TITLE, BURNER_TITLE, reason, createFeed };
