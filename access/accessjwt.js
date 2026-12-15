/*
 * accessjwt.js - check Cloudflare Access's signed login token against the email header (OPS2-1, audit M2a, 2026-11-12).
 * The Python apps use accessjwt.py: same rules, same test vectors (test\accessjwt-vectors.json).
 *
 * WHY: every app decides who you are from Cf-Access-Authenticated-User-Email, a plain header. Cloudflare also sends
 * Cf-Access-Jwt-Assertion, a token signed by the team's keys that carries the same email. Checking the signature makes
 * "who is this" something only Cloudflare can say.
 *
 * Settings: accessjwt.json next to this file (ACCESSJWT_FILE for tests), re-read when it changes, last good copy kept.
 * Per-app modes (CR-28, 2026-12-08): "modes": { "hub": "enforce", "picks": "report", ... }; an app not listed (or no app name) uses "mode".
 * check(get, app) / middleware(rep, { app }) / reporter(file, { app }) name the app; an unknown mode in "modes" is ignored for that app.
 *   mode  off      nothing is checked (verdict "off")
 *         report   everything is checked, nothing is refused (allow is always true); count the verdicts
 *         enforce  allow is false for missing / invalid / mismatch / nokeys
 *
 * check(get) -> Promise<{ verdict, allow, reason, email }>, where get(name) returns a request header:
 *   off       mode off
 *   exempt    no Cf-Ray: not through Cloudflare (LanPath strips every Cf-* header on purpose; loopback callers have none)
 *   anonymous through Cloudflare, no email header and no token (an Access bypass path such as the manifest)
 *   ok        signature, issuer, audience and time good, and the token's email equals the header's (any case)
 *   missing   an email header and no token
 *   invalid   a token that fails a check (reason says which)
 *   mismatch  a good token whose email differs from the header's
 *   nokeys    the signing keys could not be fetched yet (report: allowed; enforce: refused, fail closed)
 *
 * Audience: a token is accepted when its aud is ANY of the configured Access apps. The hub rewrites Host for the apps behind
 * it, so the hostname cannot reliably pick one, and it does not need to: every one of these apps lets in only family members,
 * and the email inside the token is what is trusted. A family member's own token can only ever prove their own email.
 *
 * Keys: fetched from certs_url at the first check, again every 6 hours, and at once (at most once a minute) when a token names
 * a key id we do not have (Cloudflare rotates with an overlap). A failed fetch keeps the last good keys.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const FILE = () => process.env.ACCESSJWT_FILE || path.join(__dirname, "accessjwt.json");
const MODES = ["off", "report", "enforce"];
const SKEW_S = 60;
const REFRESH_MS = 6 * 3600e3;
const MIN_FETCH_GAP_MS = 60e3;

// ------------------------------------------------------------------ settings
const OFF = { mode: "off", modes: {}, issuer: "", certsUrl: "", audiences: new Set() };
let cfgCache = { key: null, cfg: OFF };
function settings() {
  const file = FILE();
  try {
    const st = fs.statSync(file);
    const key = `${file}|${st.mtimeMs}|${st.size}`;
    if (cfgCache.key === key) return cfgCache.cfg;
    const j = JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, ""));
    const mode = MODES.includes(j.mode) ? j.mode : null;
    const team = String(j.team_domain || "").trim().toLowerCase();
    const audiences = new Set(Object.values(j.audiences || {}).map((a) => String(a).trim()).filter((a) => /^[0-9a-f]{64}$/.test(a)));
    // A file we cannot fully understand keeps the last good copy (like people.json): a typo never turns the check off by itself.
    const modes = {};
    for (const [app, m] of Object.entries(j.modes && typeof j.modes === "object" ? j.modes : {})) if (MODES.includes(m)) modes[String(app).toLowerCase()] = m;
    if (mode && /^[a-z0-9-]+\.cloudflareaccess\.com$/.test(team) && audiences.size) {
      cfgCache = { key, cfg: { mode, modes, issuer: `https://${team}`, certsUrl: String(j.certs_url || `https://${team}/cdn-cgi/access/certs`), audiences } };
    } else cfgCache = { key, cfg: cfgCache.cfg };
  } catch { /* missing or broken: keep the last good copy */ }
  return cfgCache.cfg;
}

// The mode for one app: its line in "modes", else the file's "mode".
function modeFor(app, cfg = settings()) {
  const k = String(app || "").toLowerCase();
  return (k && Object.prototype.hasOwnProperty.call(cfg.modes || {}, k)) ? cfg.modes[k] : cfg.mode;
}

// ------------------------------------------------------------------ keys
let keys = { url: "", byKid: new Map(), at: 0, tried: 0, error: "" };
let inflight = null;
let fetcher = (url) => fetch(url, { signal: AbortSignal.timeout(5000) }).then((r) => { if (!r.ok) throw new Error(`certs HTTP ${r.status}`); return r.json(); });

function loadJwks(j) {
  const m = new Map();
  for (const k of (j && Array.isArray(j.keys) ? j.keys : [])) {
    if (!k || k.kty !== "RSA" || !k.kid || !k.n || !k.e || (k.alg && k.alg !== "RS256")) continue;
    try { m.set(String(k.kid), crypto.createPublicKey({ key: { kty: "RSA", n: k.n, e: k.e }, format: "jwk" })); } catch { /* skip a bad key */ }
  }
  return m;
}

function refresh(url, force) {
  const now = Date.now();
  if (inflight) return inflight;
  if (!force && keys.url === url && keys.byKid.size && now - keys.at < REFRESH_MS) return Promise.resolve();
  if (now - keys.tried < MIN_FETCH_GAP_MS && keys.url === url) return Promise.resolve();
  keys.tried = now;
  inflight = Promise.resolve().then(() => fetcher(url)).then((j) => {
    const m = loadJwks(j);
    if (!m.size) throw new Error("certs had no usable RS256 keys");
    keys = { url, byKid: m, at: Date.now(), tried: keys.tried, error: "" };
  }).catch((e) => { keys.error = String((e && e.message) || e); /* keep the last good keys */ })
    .finally(() => { inflight = null; });
  return inflight;
}

// ------------------------------------------------------------------ token
const b64json = (s) => JSON.parse(Buffer.from(s, "base64url").toString("utf8"));

// Pure: judge one token with the keys we have. Returns { verdict: ok|invalid|mismatch|unknown-kid, reason, email }.
function judge(token, headerEmail, cfg, byKid, nowS) {
  const parts = String(token).split(".");
  if (parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9_-]*$/.test(p)) || !parts[0] || !parts[1] || !parts[2]) return { verdict: "invalid", reason: "not a token" };
  let head, claims;
  try { head = b64json(parts[0]); claims = b64json(parts[1]); } catch { return { verdict: "invalid", reason: "unreadable token" }; }
  if (!head || head.alg !== "RS256") return { verdict: "invalid", reason: `algorithm ${head && head.alg}` };
  const key = byKid.get(String(head.kid || ""));
  if (!key) return { verdict: "unknown-kid", reason: "unknown signing key" };
  let good = false;
  try { good = crypto.verify("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], "base64url")); } catch { good = false; }
  if (!good) return { verdict: "invalid", reason: "bad signature" };
  if (!claims || typeof claims !== "object") return { verdict: "invalid", reason: "no claims" };
  if (claims.iss !== cfg.issuer) return { verdict: "invalid", reason: "wrong issuer" };
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.some((a) => cfg.audiences.has(String(a)))) return { verdict: "invalid", reason: "wrong audience" };
  if (typeof claims.exp !== "number" || nowS > claims.exp + SKEW_S) return { verdict: "invalid", reason: "expired" };
  if (typeof claims.nbf === "number" && nowS + SKEW_S < claims.nbf) return { verdict: "invalid", reason: "not yet valid" };
  if (typeof claims.iat === "number" && nowS + SKEW_S < claims.iat) return { verdict: "invalid", reason: "issued in the future" };
  const email = String(claims.email || "").trim().toLowerCase();
  if (headerEmail && email !== headerEmail) return { verdict: "mismatch", reason: "token email differs from the header", email };
  return { verdict: "ok", reason: "", email };
}

const REFUSE = new Set(["missing", "invalid", "mismatch", "nokeys"]);
function out(mode, verdict, reason, email) {
  return { verdict, mode, reason: reason || "", email: email || "", allow: !(mode === "enforce" && REFUSE.has(verdict)) };
}

async function check(get, app) {
  const cfg = settings();
  const mode = modeFor(app, cfg);
  if (mode === "off") return out(mode, "off");
  const h = (n) => String(get(n) || "").trim();
  if (!h("cf-ray")) return out(mode, "exempt");
  const email = h("cf-access-authenticated-user-email").toLowerCase();
  const token = h("cf-access-jwt-assertion");
  if (!token) return email ? out(mode, "missing", "email header without a token") : out(mode, "anonymous");
  await refresh(cfg.certsUrl, false);
  if (!keys.byKid.size) return out(mode, "nokeys", keys.error || "no signing keys yet");
  const nowS = Math.floor(Date.now() / 1000);
  let r = judge(token, email, cfg, keys.byKid, nowS);
  if (r.verdict === "unknown-kid") { await refresh(cfg.certsUrl, true); r = judge(token, email, cfg, keys.byKid, nowS); }
  if (r.verdict === "unknown-kid") r = { verdict: "invalid", reason: "unknown signing key" };
  return out(mode, r.verdict, r.reason, r.email);
}

// ------------------------------------------------------------------ report counter
// One small JSON file per app (in that app's own data folder: services cannot write into access\). Counts per verdict and the
// last 20 problems (time, verdict, reason, header email, path; never the token). Written at most every 30 s.
function reporter(file, opts = {}) {
  const app = opts.app || "";
  const every = opts.everyMs ?? 30e3;
  let state = { since: new Date().toISOString(), counts: {}, problems: [] };
  try { const j = JSON.parse(fs.readFileSync(file, "utf8")); if (j && j.counts) state = { since: j.since || state.since, counts: j.counts, problems: Array.isArray(j.problems) ? j.problems : [] }; } catch { /* new file */ }
  let timer = null;
  const flush = () => { timer = null; try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file + ".tmp", JSON.stringify({ ...state, at: new Date().toISOString(), mode: modeFor(app) }, null, 1)); fs.renameSync(file + ".tmp", file); } catch { /* best effort */ } };
  return {
    note(result, info = {}) {
      if (!result || result.verdict === "off" || result.verdict === "exempt") return; // exempt = loopback / LanPath: not judged, not counted
      state.counts[result.verdict] = (state.counts[result.verdict] || 0) + 1;
      if (REFUSE.has(result.verdict)) {
        state.problems.unshift({ at: new Date().toISOString(), verdict: result.verdict, reason: result.reason, email: String(info.email || "").slice(0, 120), path: String(info.path || "").split("?")[0].slice(0, 200) });
        state.problems.length = Math.min(state.problems.length, 20);
      }
      if (!timer) { timer = setTimeout(flush, every); if (timer.unref) timer.unref(); }
    },
    flush() { if (timer) clearTimeout(timer); flush(); },
    state: () => state,
  };
}

// Express-style middleware for M2b: check, note, refuse with 403 only when the mode says so.
// opts: { app } names the app's line in "modes"; { skip(req) } leaves a request alone entirely (not checked, not counted),
// for paths Cloudflare Access lets through without a login (Grammy's kiosk and Twilio webhook).
function middleware(rep, opts = {}) {
  return (req, res, next) => {
    if (opts.skip && opts.skip(req)) return next();
    check((n) => req.get(n), opts.app).then((r) => {
      req.accessJwt = r;
      if (rep) rep.note(r, { email: req.get("cf-access-authenticated-user-email"), path: req.originalUrl || req.url });
      if (r.allow) return next();
      res.status(403).type("text/plain").send("Sign-in could not be confirmed. Reload the page to sign in again.");
    }, next);
  };
}

const _test = {
  setFetcher(f) { fetcher = f; },
  reset() { keys = { url: "", byKid: new Map(), at: 0, tried: 0, error: "" }; inflight = null; cfgCache = { key: null, cfg: OFF }; },
  keys: () => keys,
};

module.exports = { check, judge, settings, modeFor, loadJwks, reporter, middleware, MODES, _test };
