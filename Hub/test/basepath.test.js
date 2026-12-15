/* A hub entry with a basePath exposes ONE path of an app: the family-visible door onto a Alex-only app (G.1, Message Grammy). */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubbase-"));
process.env.HEALTH_FILE = path.join(tmp, "health.json");
process.env.MEDIA_FILE = path.join(tmp, "media.json");
process.env.CALENDAR_KEY_FILE = path.join(tmp, "no-key.json");
process.env.INBOX_DIR = path.join(tmp, "inbox");

const seen = [];
const fake = http.createServer((req, res) => {
  seen.push({ url: req.url, email: req.headers["cf-access-authenticated-user-email"] || null });
  if (req.url === "/family/go") { res.writeHead(302, { Location: "/family/login" }); return res.end(); }
  // Like Scrutiny (gin): a trailing-slash redirect that puts X-Forwarded-Prefix in front of the path when the header is present.
  if (req.url === "/family/web") { res.writeHead(301, { Location: (req.headers["x-forwarded-prefix"] || "") + "/family/web/" }); return res.end(); }
  if (req.url === "/admin/secret") { res.writeHead(200); return res.end("admin"); }
  if (req.url === "/family/api/summary") { res.writeHead(200, { "Content-Type": "application/json" }); return res.end(JSON.stringify({ waiting: 2 })); }
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ path: req.url }));
});
let hub, base;
test.before(async () => {
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  const target = `http://127.0.0.1:${fake.address().port}`;
  const apps = require("../src/apps");
  apps.length = 0;
  apps.push({ key: "secret", name: "Secret", target, private: true });                                  // the whole app: Alex only
  apps.push({ key: "door", name: "Door", target, basePath: "/family", private: false, summary: { path: "/family/api/summary", read: (d) => ({ stats: [[d.waiting, "waiting", ""]], note: "" }) } });
  const { app } = require("../src/server");
  hub = app.listen(0);
  await new Promise((r) => hub.once("listening", r));
  base = `http://127.0.0.1:${hub.address().port}`;
});
test.after(() => { hub.close(); fake.close(); });

test("the entry reaches only its base path, with the viewer's email, for the whole family", async () => {
  seen.length = 0;
  const r = await fetch(`${base}/door/api/messages?x=1`, { headers: { "Cf-Access-Authenticated-User-Email": "kid@example.com" } });
  assert.deepStrictEqual(await r.json(), { path: "/family/api/messages?x=1" });
  assert.deepStrictEqual(seen[0], { url: "/family/api/messages?x=1", email: "kid@example.com" });
  assert.strictEqual((await fetch(`${base}/door/`)).status, 200);
  assert.strictEqual(seen.at(-1).url, "/family/");
});

test("a path-traversal try cannot climb out of the base path into the private part of the app", async () => {
  for (const p of ["/door/../admin/secret", "/door/%2e%2e/admin/secret", "/door/..%2fadmin/secret", "/door/api/../../admin/secret"]) {
    seen.length = 0;
    const r = await fetch(`${base}${p}`, { headers: { "Cf-Access-Authenticated-User-Email": "kid@example.com" } });
    assert.ok(!seen.some((s) => s.url === "/admin/secret"), `${p} -> upstream saw ${JSON.stringify(seen.map((s) => s.url))}`);
    assert.notStrictEqual(await r.text(), "admin");
  }
});

test("the hub itself refuses a dot-dot to an entry with a base path, even when sent raw", async () => {
  const raw = (p) => new Promise((resolve) => {
    const req = http.request({ host: "127.0.0.1", port: hub.address().port, path: p, method: "GET" }, (res) => { res.resume(); resolve(res.statusCode); });
    req.end();
  });
  seen.length = 0;
  for (const p of ["/door/../admin/secret", "/door/%2e%2e/admin/secret", "/door/api/..%2f..%2fadmin/secret", "/door/%2E%2E%5Cadmin/secret"]) assert.strictEqual(await raw(p), 400, p);
  assert.strictEqual(seen.length, 0, "nothing reached the app");
  assert.strictEqual(await raw("/door/api/a..b/c"), 200, "a name that merely contains two dots is fine");
});

test("redirects stay inside the entry; the whole private entry is still Alex only", async () => {
  const g = await fetch(`${base}/door/go`, { redirect: "manual" });
  assert.strictEqual(g.headers.get("location"), "/door/login", "the base path is stripped before the key is added");
  const w = await fetch(`${base}/door/web`, { redirect: "manual" });
  assert.strictEqual(w.headers.get("location"), "/door/web/", "no X-Forwarded-Prefix for a basePath entry, so the app cannot double the prefix (Scrutiny 2026-11-22)");
  assert.strictEqual(w.status, 302, "a basePath entry's 301 is passed on as a 302 so a phone never keeps it");
  seen.length = 0;
  const d = await fetch(`${base}/door/door/web/x.css?v=1`, { redirect: "manual" });
  assert.strictEqual(d.status, 302);
  assert.strictEqual(d.headers.get("location"), "/door/web/x.css?v=1", "a doubled key goes back to the real address");
  assert.strictEqual(seen.length, 0, "and never reaches the app");
  assert.strictEqual((await fetch(`${base}/secret/`, { headers: { "Cf-Access-Authenticated-User-Email": "kid@example.com" } })).status, 403);
  assert.strictEqual((await fetch(`${base}/secret/`, { headers: { "Cf-Access-Authenticated-User-Email": "alex@example.com" } })).status, 200);
});

test("the tile summary can use a path under the base", async () => {
  const apps = await (await fetch(`${base}/_hub/apps`, { headers: { "Cf-Access-Authenticated-User-Email": "kid@example.com" } })).json();
  assert.deepStrictEqual(apps.map((a) => a.key), ["door"]);
  assert.deepStrictEqual(apps[0].stats, [[2, "waiting", ""]]);
});

test("every real apps.js entry with a basePath keeps its tile and Today paths inside it (the tile fetch ignores basePath)", { skip: "the kit carries only the sample apps" }, () => {
  const src = require("fs").readFileSync(require("path").join(__dirname, "..", "src", "apps.js"), "utf8");
  const real = new Function("module", "require", src + "; return module.exports;")({ exports: {} }, require);
  const withBase = real.filter((a) => a.basePath);
  assert.ok(withBase.length >= 1);
  for (const a of withBase) {
    if (a.summary) assert.ok(a.summary.path.startsWith(a.basePath + "/"), `${a.key} summary.path ${a.summary.path}`);
    if (a.today) assert.ok(a.today.startsWith(a.basePath + "/"), `${a.key} today ${a.today}`);
  }
});
