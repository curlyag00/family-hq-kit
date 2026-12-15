/* CR-8 (2026-12-07): the hub signs the viewer it forwards. A caller's own X-Parker-Viewer never passes through; the hub's own is valid.
   Keys are made in a temp folder (HUB_VIEWER_KEY / PARKER_VIEWER_PUBKEYS); the real ones are never touched. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubviewer-"));
process.env.HEALTH_FILE = path.join(tmp, "health.json");
process.env.MEDIA_FILE = path.join(tmp, "media.json");
process.env.CALENDAR_KEY_FILE = path.join(tmp, "no-key.json");
process.env.INBOX_DIR = path.join(tmp, "inbox");
require(path.join(__dirname, "..", "..", "access", "make-viewer-keys")).make(tmp);
process.env.HUB_VIEWER_KEY = path.join(tmp, "Hub", "data", "viewer-sign.key");
process.env.PARKER_VIEWER_PUBKEYS = path.join(tmp, "access", "viewer-sign.pub");
const V = require(path.join(__dirname, "..", "..", "access", "viewer"));

let hub, base, echo, seen;
test.before(async () => {
  echo = http.createServer((req, res) => { seen = req.headers; res.end("ok"); });
  await new Promise((r) => echo.listen(0, "127.0.0.1", r));
  const apps = require("../src/apps");
  apps.length = 0;
  apps.push({ key: "echo", name: "Echo", target: `http://127.0.0.1:${echo.address().port}`, private: false });
  const { app } = require("../src/server");
  hub = app.listen(0);
  await new Promise((r) => hub.once("listening", r));
  base = `http://127.0.0.1:${hub.address().port}`;
});
test.after(() => { hub.close(); echo.close(); echo.closeAllConnections?.(); });

const EMAIL = "kid@example.com";

test("the proxy drops a forged signature and adds its own, which the app accepts", async () => {
  const r = await fetch(base + "/echo/x", { headers: { "cf-access-authenticated-user-email": EMAIL, "x-parker-viewer": "forged|1700000000|" + "A".repeat(86) } });
  assert.strictEqual(r.status, 200);
  assert.ok(!String(seen["x-parker-viewer"]).startsWith("forged"));
  const j = V.judge(seen["x-parker-viewer"], seen["cf-access-authenticated-user-email"], V.publicKeys());
  assert.strictEqual(j.verdict, "ok");
});

test("no email: a passed-through signature is removed, nothing is signed", async () => {
  await fetch(base + "/echo/y", { headers: { "x-parker-viewer": V.sign(require("crypto").createPrivateKey(fs.readFileSync(process.env.HUB_VIEWER_KEY)), EMAIL) } });
  assert.strictEqual(seen["x-parker-viewer"], undefined);
});
