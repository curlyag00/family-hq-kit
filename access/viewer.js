/*
 * viewer.js - the signed viewer (CR-8, 2026-12-07; step 1 of 2).
 *
 * Why: every app trusts `Cf-Access-Authenticated-User-Email`. Cloudflare sets it at the edge, but any program on this machine can send
 * it to an app's loopback port and be anyone. Now the hub (and the Assistant, for calls it makes as a viewer) also send
 *   X-Parker-Viewer: <email>|<unix seconds>|<Ed25519 signature of "parker-viewer:v1:<email>:<seconds>", base64url>
 * signed with a private key only they can read (Hub\data\viewer-sign.key, Assistant\data\viewer-sign.key). The public keys are
 * access\viewer-sign.pub and access\assistant-sign.pub (every service can read access\). Made once by access\make-viewer-keys.js.
 *
 * Apps ask viewerEmail(req, { report }) instead of reading the header themselves. The mode is in access\viewer.json (re-read on change):
 *   report  (step 1, now): returns the plain header exactly as before and only COUNTS what it saw (ok / unsigned / bad) in the app's
 *           own data\viewer-report.json, so a week of real traffic shows whether anything legitimate arrives unsigned.
 *   enforce (step 2, CR-9): an unsigned or bad viewer is treated as no viewer.
 *   off     : plain header, nothing counted.
 * A request with neither header is "anonymous" (the hub's tile summaries, the Tech page): never a problem.
 * The signature is good for 60 s, must carry the same email as the plain header, and may come from either key.
 *
 * Per-app modes (step 3, 2026-12-14, same shape as accessjwt.json): "modes": { "grades": "enforce", ... }; an app not listed uses "mode".
 * viewerEmail(req, { report, app }) / reporter(file, { app }) / middleware(report, { app }) name the app. middleware() is the one-line
 * wiring for every other app: it judges and counts each request once and, only when that app's mode is enforce, removes the plain
 * email header from an unsigned / bad request, so every later read of the header in the app sees no viewer. access\viewer.py is the
 * same for the Python apps.
 */
"use strict";
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const MODES = ["off", "report", "enforce"];
const MAX_AGE_S = 60;
const FUTURE_S = 5;
const HEADER = "x-parker-viewer";
const EMAIL_HEADER = "cf-access-authenticated-user-email";
const CONFIG = () => process.env.PARKER_VIEWER_CONFIG || path.join(__dirname, "viewer.json");
// Public keys to accept. PARKER_VIEWER_PUBKEYS (a list separated by ";") is for tests and the smoke test.
const PUBKEYS = () => (process.env.PARKER_VIEWER_PUBKEYS
  ? process.env.PARKER_VIEWER_PUBKEYS.split(";").filter(Boolean)
  : [path.join(__dirname, "viewer-sign.pub"), path.join(__dirname, "assistant-sign.pub")]);

const message = (email, ts) => Buffer.from(`parker-viewer:v1:${email}:${ts}`, "utf8");
const clean = (e) => String(e || "").trim().toLowerCase();

// ------------------------------------------------------------------ settings (re-read on change, last good copy kept)
let cfg = { key: null, mode: "report", modes: {} };
// mode(app): the app's line in "modes", else the file's "mode".
function mode(app) {
  const file = CONFIG();
  try {
    const st = fs.statSync(file);
    const key = `${file}|${st.mtimeMs}|${st.size}`;
    if (cfg.key !== key) {
      const j = JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, ""));
      const modes = {};
      for (const [a, m] of Object.entries(j.modes && typeof j.modes === "object" ? j.modes : {})) if (MODES.includes(m)) modes[String(a).toLowerCase()] = m;
      cfg = { key, mode: MODES.includes(j.mode) ? j.mode : cfg.mode, modes };
    }
  } catch { /* missing or broken: keep the last good mode (report by default) */ }
  const k = app ? String(app).toLowerCase() : "";
  return k && Object.prototype.hasOwnProperty.call(cfg.modes, k) ? cfg.modes[k] : cfg.mode;
}

// ------------------------------------------------------------------ keys (cached per file, re-read when the file changes)
const keyCache = new Map();
function readKey(file, kind) {
  try {
    const st = fs.statSync(file);
    const stamp = `${st.mtimeMs}|${st.size}`;
    const hit = keyCache.get(file);
    if (hit && hit.stamp === stamp) return hit.key;
    const pem = fs.readFileSync(file, "utf8");
    const key = kind === "private" ? crypto.createPrivateKey(pem) : crypto.createPublicKey(pem);
    keyCache.set(file, { stamp, key });
    return key;
  } catch { return null; }
}
const publicKeys = () => PUBKEYS().map((f) => readKey(f, "public")).filter(Boolean);

// ------------------------------------------------------------------ signing (hub and Assistant)
function sign(privateKey, email, nowS = Math.floor(Date.now() / 1000)) {
  const e = clean(email);
  const sig = crypto.sign(null, message(e, nowS), privateKey).toString("base64url");
  return `${e}|${nowS}|${sig}`;
}

// signer(keyFile).headers(email) -> the two headers for a call made as that viewer ({} with no email). With no readable key it
// sends only the plain header, as before, so nothing breaks before the key exists; the app's report then counts it as unsigned.
function signer(keyFile) {
  return {
    headers(email) {
      if (!email) return {};
      const out = { "Cf-Access-Authenticated-User-Email": email };
      const k = readKey(keyFile, "private");
      if (k) { try { out["X-Parker-Viewer"] = sign(k, email); } catch { /* unsigned */ } }
      return out;
    },
    // For a proxy: drop any incoming X-Parker-Viewer (a caller must never pass its own off as ours) and sign the email it carries.
    restamp(headers) {
      for (const k of Object.keys(headers)) if (k.toLowerCase() === HEADER) delete headers[k];
      const email = headers[EMAIL_HEADER] || headers["Cf-Access-Authenticated-User-Email"];
      const k = email && readKey(keyFile, "private");
      if (k) { try { headers[HEADER] = sign(k, Array.isArray(email) ? email[0] : email); } catch { /* unsigned */ } }
      return headers;
    },
    ready: () => !!readKey(keyFile, "private"),
  };
}

// ------------------------------------------------------------------ checking (apps)
// Pure. -> { verdict: ok | unsigned | bad | anonymous, reason, email }
function judge(signed, plainEmail, keys, nowS = Math.floor(Date.now() / 1000)) {
  const plain = clean(plainEmail);
  const s = String(signed || "").trim();
  if (!s) return plain ? { verdict: "unsigned", reason: "email without a signature", email: "" } : { verdict: "anonymous", reason: "", email: "" };
  const parts = s.split("|");
  if (parts.length !== 3 || !/^\d{9,11}$/.test(parts[1]) || !/^[A-Za-z0-9_-]{40,120}$/.test(parts[2])) return { verdict: "bad", reason: "not a signature", email: "" };
  const email = clean(parts[0]), ts = Number(parts[1]);
  if (!email) return { verdict: "bad", reason: "no email in the signature", email: "" };
  if (nowS - ts > MAX_AGE_S) return { verdict: "bad", reason: "expired", email };
  if (ts - nowS > FUTURE_S) return { verdict: "bad", reason: "from the future", email };
  const sig = Buffer.from(parts[2], "base64url");
  const good = keys.some((k) => { try { return crypto.verify(null, message(email, ts), k, sig); } catch { return false; } });
  if (!good) return { verdict: "bad", reason: keys.length ? "bad signature" : "no public key to check with", email };
  if (email !== plain) return { verdict: "bad", reason: "signed email differs from the header", email };
  return { verdict: "ok", reason: "", email };
}

const header = (req, name) => {
  if (req && typeof req.get === "function") return req.get(name) || "";
  const v = req && req.headers && req.headers[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : (v || "");
};

// The app's question: who is this? In report / off the plain header, exactly as the app read it before (the app trims / lowercases
// as it always did). In enforce only a good signature's email counts. Judged once per request (req.parkerViewer).
function viewerEmail(req, opts = {}) {
  const m = mode(opts.app || (opts.report && opts.report.app));
  const plain = header(req, EMAIL_HEADER);
  if (m === "off") return plain;
  let r = req && req.parkerViewer;
  if (!r) {
    r = judge(header(req, HEADER), plain, publicKeys());
    // An unsigned email that came straight from Cloudflare (an old hostname, not through the hub) is told apart in the report.
    if (r.verdict === "unsigned" && header(req, "cf-ray")) r = { ...r, reason: "email without a signature (straight from Cloudflare, not the hub)" };
    if (req) req.parkerViewer = r;
    if (opts.report) opts.report.note(r, { email: plain, path: (req && (req.originalUrl || req.url)) || "" });
  }
  if (m === "enforce") return r.verdict === "ok" ? plain : "";
  return plain;
}

// Express / connect middleware for an app's whole request path (mount it first). Judges and counts once per request; in enforce removes
// the plain email header from an unsigned / bad request so the app sees no viewer. Never refuses by itself. opts: { app, skip(req) }.
function middleware(rep, opts = {}) {
  const app = opts.app || (rep && rep.app);
  return (req, res, next) => {
    if (opts.skip && opts.skip(req)) return next();
    const email = viewerEmail(req, { report: rep, app });
    if (!email && mode(app) === "enforce") delete req.headers[EMAIL_HEADER];
    next();
  };
}

// ------------------------------------------------------------------ report counter (the app's own data folder)
// Counts per verdict and the last 20 problems (time, verdict, reason, header email, path; never a signature). Written at most every 30 s.
function reporter(file, opts = {}) {
  const every = opts.everyMs ?? (Number(process.env.PARKER_VIEWER_FLUSH_MS) || 30e3);   // the smoke test sets 200
  let state = { since: new Date().toISOString(), counts: {}, problems: [] };
  try { const j = JSON.parse(fs.readFileSync(file, "utf8")); if (j && j.counts) state = { since: j.since || state.since, counts: j.counts, problems: Array.isArray(j.problems) ? j.problems : [] }; } catch { /* new file */ }
  let timer = null;
  const flush = () => {
    timer = null;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file + ".tmp", JSON.stringify({ ...state, at: new Date().toISOString(), mode: mode(opts.app) }, null, 1));
      fs.renameSync(file + ".tmp", file);
    } catch { /* best effort */ }
  };
  return {
    note(r, info = {}) {
      if (!r) return;
      state.counts[r.verdict] = (state.counts[r.verdict] || 0) + 1;
      if (r.verdict === "unsigned" || r.verdict === "bad") {
        state.problems.unshift({ at: new Date().toISOString(), verdict: r.verdict, reason: r.reason, email: String(info.email || "").slice(0, 120), path: String(info.path || "").split("?")[0].slice(0, 200) });
        state.problems.length = Math.min(state.problems.length, 20);
      }
      if (!timer) { timer = setTimeout(flush, every); if (timer.unref) timer.unref(); }
    },
    flush() { if (timer) clearTimeout(timer); flush(); },
    state: () => state,
    app: opts.app || "",
  };
}

// The usual wiring: forApp("house", dataDir) -> the middleware, counting into <dataDir>\viewer-report.json.
function forApp(app, dataDir, opts = {}) {
  return middleware(reporter(path.join(dataDir, "viewer-report.json"), { app }), { ...opts, app });
}

module.exports = { viewerEmail, judge, sign, signer, reporter, middleware, forApp, mode, publicKeys, MODES, MAX_AGE_S, HEADER };
