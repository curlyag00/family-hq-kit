/*
 * sign-viewer.js - prints an X-Parker-Viewer value for the private person in people.json, signed with the hub's key, for the HQ PC's
 * own checking scripts (app-audit.ps1) that call apps directly on 127.0.0.1. Without it the apps count those calls as "unsigned" on the
 * Tech row "Signed viewer" (2026-12-14: ~36 a day per app). Prints nothing when the key cannot be read (the caller then sends the plain
 * email as before). The value is good for 60 s (viewer.js MAX_AGE_S), so callers re-sign at least every 50 s.
 *   node access\sign-viewer.js [keyFile]
 */
const path = require("path");
const fs = require("fs");
const { signer } = require("./viewer");

const keyFile = process.argv[2] || path.join(__dirname, "..", "Hub", "data", "viewer-sign.key");
let email = "";
try {
  const p = JSON.parse(fs.readFileSync(process.env.PEOPLE_FILE || path.join(__dirname, "people.json"), "utf8"));
  email = ((p.people || []).find((x) => x.level === "private") || {}).email || "";
} catch { /* no people file: nothing to sign */ }
process.stdout.write(signer(keyFile).headers(email)["X-Parker-Viewer"] || "");
