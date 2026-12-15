// HB-5 (2026-11-12): the hub service worker and its off switch, and the offline Today / install card hooks on the home page.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hub-sw-"));
process.env.SW_OFF_FILE = path.join(dir, "sw-off");
process.env.HEALTH_FILE = path.join(dir, "health.json");
let hub, base;
test.before(async () => {
  const { app } = require("../src/server");
  hub = app.listen(0);
  await new Promise((r) => hub.once("listening", r));
  base = `http://127.0.0.1:${hub.address().port}`;
});
test.after(() => hub && hub.close());

test("/sw.js is the real worker until Hub\\data\\sw-off exists, then a self-unregistering one", async () => {
  let r = await fetch(`${base}/sw.js`);
  let body = await r.text();
  assert.strictEqual(r.status, 200);
  assert.match(body, /const CACHE = 'hub-v14'/);
  fs.writeFileSync(process.env.SW_OFF_FILE, "");
  r = await fetch(`${base}/sw.js`);
  body = await r.text();
  assert.match(r.headers.get("content-type"), /javascript/);
  assert.strictEqual(r.headers.get("cache-control"), "private, no-cache");
  assert.match(body, /registration\.unregister\(\)/);
  assert.match(body, /caches\.delete/);
  fs.unlinkSync(process.env.SW_OFF_FILE);
  assert.match(await (await fetch(`${base}/sw.js`)).text(), /hub-v14/, "deleting the file brings the real worker back, no restart");
});

test("the worker keeps only the hub's own files, never a /_hub/ answer or an app path", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "public", "sw.js"), "utf8");
  const own = JSON.parse(src.match(/const OWN = (\[[\s\S]*?\]);/)[1].replace(/'/g, '"'));
  for (const p of ["/", "/_shared/tokens.css", "/_shared/ui.js", "/_shared/theme.js"]) assert.ok(own.includes(p), p);
  assert.ok(!own.some((p) => p.startsWith("/_hub/")), "no API answers in the cache");
  assert.ok(own.every((p) => p === "/" || /^\/(_shared\/(icons\/)?)?[\w.-]+$/.test(p)), "no app folders");
  assert.match(src, /!r\.redirected/, "a sign-in redirect is never stored as the hub");
});

test("both workers (the real one and the off switch) are valid JavaScript", async () => {
  const vm = require("vm");
  assert.doesNotThrow(() => new vm.Script(fs.readFileSync(path.join(__dirname, "..", "public", "sw.js"), "utf8")), "public/sw.js must compile");
  fs.writeFileSync(process.env.SW_OFF_FILE, "");
  const kill = await (await fetch(`${base}/sw.js`)).text();
  fs.unlinkSync(process.env.SW_OFF_FILE);
  assert.doesNotThrow(() => new vm.Script(kill), "the off-switch worker must compile");
});

test("every file the worker stores is really served", async () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "public", "sw.js"), "utf8");
  const own = JSON.parse(src.match(/const OWN = (\[[\s\S]*?\]);/)[1].replace(/'/g, '"'));
  for (const p of own) assert.strictEqual((await fetch(base + p)).status, 200, p);
});

test("the home page paints the last Today read-only offline and has the install card", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
  assert.match(html, /id="offlineBar"/);
  assert.match(html, /id="installCard"/);
  assert.match(html, /You're offline/);
  assert.match(html, /beforeinstallprompt/);
  assert.match(html, /Add to Home Screen/);
  assert.match(html, /actions: \[\]/, "the offline copy has no check-off buttons");
});
