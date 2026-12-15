/*
 * testviewer.js - the signed viewer for app tests (CR-9, 2026-12-14). An app test must never depend on the live access\viewer.json
 * (per-app modes since 2026-12-14) or the live keys. pin() makes throwaway key pairs in a temp folder, points access\viewer.js at them and
 * at a temp settings file, and hands back a signer that does what the hub does:
 *
 *   const tv = require("../../access/testviewer").pin();            // "live": as access\viewer.json is live (report, Grades / Tracks / Binder
 *                                                                   // enforce; step 3, 2026-12-14); pin({ mode: "enforce" }) = every app enforces
 *   fetch(url, { headers: tv.headers("alex@example.com") })         // plain email + a good X-Parker-Viewer, as the hub forwards it
 *   fetch(url, { headers: tv.forged("alex@example.com") })          // the plain email only: any local program could send that
 *   tv.setMode("report")                                           // re-read by viewer.js on the next request
 *
 * family-core\testkit.js calls pin() in setup(), so every testkit client signs like the hub. Never touches access\ or a data folder.
 */
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");

// The live per-app modes (access\viewer.json, 2026-12-14). Keep in step with that file when an app starts enforcing.
const LIVE_MODES = { grades: "enforce", tracks: "enforce", binder: "enforce" };
let pinned = null;
function pin({ mode, dir } = {}) {
  if (pinned) { if (mode) pinned.setMode(mode); return pinned; }   // one set of keys per test process; no mode = leave it as it is
  mode = mode || "live";
  const root = dir || fs.mkdtempSync(path.join(os.tmpdir(), "viewer-keys-"));
  require("./make-viewer-keys").make(root);
  process.env.PARKER_VIEWER_PUBKEYS = [path.join(root, "access", "viewer-sign.pub"), path.join(root, "access", "assistant-sign.pub")].join(";");
  process.env.PARKER_VIEWER_CONFIG = path.join(root, "viewer.json");
  const V = require("./viewer");
  const hub = V.signer(path.join(root, "Hub", "data", "viewer-sign.key"));
  const assistant = V.signer(path.join(root, "Assistant", "data", "viewer-sign.key"));
  let n = 0;
  const setMode = (m) => {
    if (m !== "live" && !V.MODES.includes(m)) throw new Error(`unknown viewer mode ${m}`);
    // viewer.js re-reads the file when its time stamp or size changes; a counter in the note keeps two quick writes apart.
    const body = m === "live" ? { mode: "report", modes: LIVE_MODES } : { mode: m };
    fs.writeFileSync(process.env.PARKER_VIEWER_CONFIG, JSON.stringify({ ...body, _n: String(++n).padStart(6, "0") }));
    const t = new Date(Date.now() + n * 1000);
    fs.utimesSync(process.env.PARKER_VIEWER_CONFIG, t, t);
  };
  setMode(mode);
  pinned = {
    root, setMode,
    headers: (email) => hub.headers(email),
    // live(email): a headers object for a test constant (const ALEX = tv.live(...)); signed afresh each time it is read or spread,
    // so a long test file never sends a signature older than 60 s.
    live: (email) => Object.defineProperties({}, {
      "Cf-Access-Authenticated-User-Email": { enumerable: true, get: () => email },
      "X-Parker-Viewer": { enumerable: true, get: () => hub.headers(email)["X-Parker-Viewer"] },
    }),
    assistant: (email) => assistant.headers(email),
    forged: (email) => (email ? { "Cf-Access-Authenticated-User-Email": email } : {}),
  };
  return pinned;
}

module.exports = { pin };
