process.env.HUB_PUSH = "off";
const fs = require("fs");
const os = require("os");
const path = require("path");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "notify-routes-"));
process.env.PUSH_DATA_DIR = dir;           // never the real data\ folder
process.env.CALENDAR_KEY_FILE = path.join(dir, "no-key.json");
const test = require("node:test");
const assert = require("node:assert");
const { app, notify } = require("../src/server");

const ALEX = "alex@example.com", KID = "zoe@example.com";
let srv, base;
test.before(async () => { srv = app.listen(0, "127.0.0.1"); await new Promise((r) => srv.once("listening", r)); base = `http://127.0.0.1:${srv.address().port}`; });
test.after(() => srv.close());
const call = (email, method = "GET", body, extra = {}) => fetch(`${base}/_hub/notify/settings`, { method, headers: { ...(email ? { "Cf-Access-Authenticated-User-Email": email } : {}), "Content-Type": "application/json", ...extra }, body: body ? JSON.stringify(body) : undefined });

test("strangers and signed-out visitors get nothing", async () => {
  assert.equal((await call(null)).status, 403);
  assert.equal((await call("stranger@evil.example")).status, 403);
});

test("Alex sees Tech and private apps; a kid sees only the apps a kid may open", { skip: "the kit carries only the sample apps" }, async () => {
  const d = await (await call(ALEX)).json(), k = await (await call(KID)).json();
  const dk = d.apps.map((a) => a.key), kk = k.apps.map((a) => a.key);
  assert.ok(dk.includes("tech") && dk.includes("deals") && dk.includes("grammy"));
  assert.ok(!kk.includes("tech") && !kk.includes("deals") && !kk.includes("grammy") && !kk.includes("ledger"));
  assert.ok(kk.includes("house"));
  assert.deepEqual(k.quiet, { on: true, start: "23:00", end: "05:00" });
});

test("a kid can change their own settings but not set an app they cannot see", async () => {
  const r = await call(KID, "PUT", { quiet: { start: "21:30" }, apps: { house: "summary", deals: "off", tech: "off" } });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.quiet.start, "21:30");
  assert.equal(j.apps.find((a) => a.key === "house").mode, "summary");
  assert.deepEqual(notify.settings(KID).apps, { house: "summary" });
  assert.equal(notify.settings(ALEX).quiet.start, "23:00", "Alex's are untouched");
});

test("a bad time is refused and another site cannot change settings", async () => {
  assert.equal((await call(ALEX, "PUT", { quiet: { start: "99:99" } })).status, 400);
  assert.equal((await call(ALEX, "PUT", { quiet: { on: false } }, { Origin: "https://evil.example" })).status, 403);
});

test("the page is served", async () => {
  const r = await fetch(`${base}/notifications/`);
  assert.equal(r.status, 200); assert.match(await r.text(), /Quiet hours/);
});
