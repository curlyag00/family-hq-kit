/*
 * hubpush.js - push to Alex's phone through the hub (roadmap AP.1d, 2026-10-30). The Node client for POST /_hub/push/send.
 *
 *   const { pushAlex } = require("../access/hubpush");
 *   const r = await pushAlex({ title, body, link: "/deals/", tag: "deal-watch", source: "deals" });   // r = { ok, sent, error }
 *
 * `urgency` is "urgent" (always buzzes), "normal" (default) or "low"; `app` is the hub app key the person can mute. `ok` is true when a phone was reached or the hub kept it quiet on purpose, so the caller can fall back to its old Home Assistant webhook when it is false. Never throws.
 * `link` may be a hub path ("/tech/") or a full https://apps.family.example/ URL. The caller's service account needs a read grant on
 * Hub\data\push-token.txt (icacls <file> /grant "NT SERVICE\<service>:R", elevated), the same as Grammy.
 */
const fs = require("fs");
const path = require("path");

const HUB = "https://apps.family.example";
const ALEX = "alex@example.com";
const hubUrl = () => process.env.HUB_URL || "http://127.0.0.1:7800";
const tokenFile = () => process.env.HUB_PUSH_TOKEN_FILE || path.join(__dirname, "..", "Hub", "data", "push-token.txt");

const fullLink = (l) => (!l ? "" : /^\//.test(l) ? HUB + l : l);

// `kind` (2026-12-02): an alert kind from Hub\src\alertroutes.js ("deals", "ups", ...). The hub then sends it to whoever Alex ticked for that
// kind on /notifications/; until he changes it, to `to` (Alex) exactly as before.
async function pushAlex({ title, body = "", link, tag, quiet, clear, source = "app", to = ALEX, urgency = "normal", app, kind }, { fetchImpl = fetch } = {}) {
  if (process.env.HUB_PUSH === "off") return { ok: false, sent: 0, error: "hub push is off (HUB_PUSH=off)" };   // tests set this so they never buzz a real phone
  let token;
  try { token = fs.readFileSync(tokenFile(), "utf8").trim(); } catch (e) { return { ok: false, sent: 0, error: `cannot read the hub token (${e.code || e.message})` }; }
  try {
    const r = await fetchImpl(`${hubUrl()}/_hub/push/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Push-Token": token },
      body: JSON.stringify({ to, title, body, link: fullLink(link), tag, quiet: quiet === true, clear: clear === true, source, urgency, app, kind }),
      signal: AbortSignal.timeout(10000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, sent: 0, error: `hub ${r.status} ${j.error || ""}`.trim() };
    const sent = j.sent || 0;
    if (!sent && (j.held > 0 || j.muted > 0)) return { ok: true, sent: 0, held: j.held || 0, muted: j.muted || 0 };   // kept quiet on purpose (quiet hours / the person's settings): no fallback buzz
    return sent > 0 ? { ok: true, sent } : { ok: false, sent: 0, error: j.skipped || "nothing was sent" };
  } catch (e) {
    return { ok: false, sent: 0, error: `hub unreachable: ${e.message}` };
  }
}

// Kids loop (CH-2 / INT-10, 2026-12-02): a "well done" toast for ONE kid, shown once on their own device by the shared page helper
// (familyUI.cheers() in shared/ui.js, which reads the hub's /_hub/cheers). Not a phone push and never to a parent: the hub stores it only for
// a kid. `key` names the moment ("chores-done-12", "todo-5-2026-12-02", "games-wordle-2026-12-02"): two reports of the same key within a
// day are kept once, whichever app sent them. Never throws; HUB_PUSH=off sends nothing. -> { ok, stored, error? }
async function cheer({ to, app, what, key, link }, { fetchImpl = fetch } = {}) {
  if (process.env.HUB_PUSH === "off") return { ok: false, stored: 0, error: "hub push is off (HUB_PUSH=off)" };
  if (!to || !app || !what || !key) return { ok: false, stored: 0, error: "need to, app, what and key" };
  let token;
  try { token = fs.readFileSync(tokenFile(), "utf8").trim(); } catch (e) { return { ok: false, stored: 0, error: `cannot read the hub token (${e.code || e.message})` }; }
  try {
    const r = await fetchImpl(`${hubUrl()}/_hub/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Push-Token": token },
      body: JSON.stringify({ app, what, to: [to], key, link, cheer: true, source: app }),
      signal: AbortSignal.timeout(10000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, stored: 0, error: `hub ${r.status} ${j.error || ""}`.trim() };
    return { ok: true, stored: j.stored || 0 };
  } catch (e) {
    return { ok: false, stored: 0, error: `hub unreachable: ${e.message}` };
  }
}

// A line in the household event feed (Family HQ's Today card), never a phone push (2026-12-12, Ancestor Miles). `audience` is family | adults |
// private, or give `to` (emails). `key` lets the hub keep a repeat within the hour once. Never throws; HUB_PUSH=off sends nothing. -> { ok, stored, error? }
// audience "house" (2026-12-13): nobody's feed, only the house critter (Hub/src/critter.js) hears it. `at` (ISO) = when it happened.
async function event({ app, what, audience = "family", to, link, key, who, at }, { fetchImpl = fetch } = {}) {
  if (process.env.HUB_PUSH === "off") return { ok: false, stored: 0, error: "hub push is off (HUB_PUSH=off)" };
  if (!app || !what) return { ok: false, stored: 0, error: "need app and what" };
  let token;
  try { token = fs.readFileSync(tokenFile(), "utf8").trim(); } catch (e) { return { ok: false, stored: 0, error: `cannot read the hub token (${e.code || e.message})` }; }
  try {
    const r = await fetchImpl(`${hubUrl()}/_hub/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Push-Token": token },
      body: JSON.stringify({ app, what, ...(Array.isArray(to) && to.length ? { to } : { audience }), link, key, who, at, source: app }),
      signal: AbortSignal.timeout(10000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, stored: 0, error: `hub ${r.status} ${j.error || ""}`.trim() };
    return { ok: true, stored: j.stored || 0 };
  } catch (e) {
    return { ok: false, stored: 0, error: `hub unreachable: ${e.message}` };
  }
}

module.exports = { pushAlex, cheer, event, fullLink, ALEX };
