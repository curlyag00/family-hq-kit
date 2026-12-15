const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

require("./helpers").setup();   // temp data dir + temp people file + shared stub (family-core/testkit.js) BEFORE the server loads
const { app } = require("../src/server");

let base, srv;
test.before(async () => {
  srv = app.listen(0);
  await new Promise((r) => srv.once("listening", r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
test.after(() => srv.close());

const j = async (url, opts = {}) => {
  const r = await fetch(base + url, { headers: { "Content-Type": "application/json" }, ...opts });
  const text = await r.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, body, text, headers: r.headers };
};

test("healthz, summary, and the empty Today page", async () => {
  assert.deepStrictEqual((await j("/healthz")).body, { ok: true });
  assert.deepStrictEqual((await j("/api/summary")).body, { count: 0, latest: null });
  const t = (await j("/api/today")).body;
  assert.match(t.today, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepStrictEqual(t.items, []);
});

test("items: add, list, validate, remove; who did it comes from the Access email", async () => {
  assert.strictEqual((await j("/api/items", { method: "POST", body: JSON.stringify({ text: "   " }) })).status, 400);
  assert.strictEqual((await j("/api/items", { method: "POST", body: JSON.stringify({ text: "x".repeat(121) }) })).status, 400);
  const r = await j("/api/items", { method: "POST", headers: { "Content-Type": "application/json", "Cf-Access-Authenticated-User-Email": "zoe@example.com" }, body: JSON.stringify({ text: "First thing" }) });
  assert.strictEqual(r.status, 201);
  const list = (await j("/api/items")).body;
  assert.strictEqual(list[0].text, "First thing");
  assert.strictEqual(list[0].added_by, "zoe");
  assert.deepStrictEqual((await j("/api/summary")).body, { count: 1, latest: "First thing" });
  assert.strictEqual((await j(`/api/items/${r.body.id}`, { method: "DELETE" })).status, 200);
  assert.strictEqual((await j(`/api/items/${r.body.id}`, { method: "DELETE" })).status, 404);
});

test("changes: needs a since date, and lists what was added", async () => {
  assert.strictEqual((await j("/api/changes")).status, 400);
  assert.strictEqual((await j("/api/changes?since=yesterday")).status, 400);
  await j("/api/items", { method: "POST", body: JSON.stringify({ text: "A change" }) });
  const c = (await j("/api/changes?since=2020-01-01")).body.changes;
  assert.ok(c.some((x) => x.what === "Added: A change"));
  assert.deepStrictEqual((await j("/api/changes?since=2999-01-01")).body.changes, []);
});

test("the assistant manifest is valid and its paths exist", async () => {
  const m = (await j("/api/agent")).body;
  assert.ok(Array.isArray(m.tools) && m.tools.length >= 1);
  for (const t of m.tools) {
    assert.match(t.name, /^[a-z][a-z0-9_]{1,40}$/);
    assert.ok(t.description.length >= 8);
    assert.match(t.path, /^\/api\/[A-Za-z0-9/_{}.-]*$/);
    assert.strictEqual(t.method === "GET", t.risk === "read", "reads are GET; writes are not");
    if (t.risk === "write") assert.ok(t.undo || t.no_undo, `${t.name} declares its undo`);
    const needsArgs = t.path.includes("{") || (t.params && (t.params.required || []).length);
    if (t.method === "GET" && !needsArgs) assert.strictEqual((await j(t.path)).status, 200, t.path);
  }
});

test("serves only public\\ and _shared\\ (never .env, source, data or the database), and no stale caching", async () => {
  for (const p of ["/.env", "/package.json", "/src/server.js", "/data/{{KEY}}.db", "/agent.json", "/migrations/001_schema.sql", "/%2e%2e/package.json", "/..%2fpackage.json", "/_shared/../package.json"]) {
    const r = await j(p);
    assert.ok(r.status === 404 || r.status === 400 || r.status === 403, `${p} -> ${r.status}`);
  }
  const page = await j("/");
  assert.strictEqual(page.status, 200);
  assert.strictEqual(page.headers.get("cache-control"), "private, no-cache");
  assert.strictEqual((await j("/_shared/family.css")).status, 200);
  assert.strictEqual((await j("/_shared/family.css")).headers.get("cache-control"), "private, no-cache");
  assert.match(page.text, /data-app="{{KEY}}"/);
  assert.ok(!/(src|href)="\//.test(page.text), "no absolute URLs in the page: the hub serves it under /{{KEY}}/");
});

test("the service worker is generated (content-hash cache name) and never keeps /api answers", async () => {
  const r = await j("/sw.js");
  assert.strictEqual(r.status, 200);
  assert.match(r.headers.get("content-type"), /javascript/);
  assert.match(r.text, /const CACHE = '{{KEY}}-[0-9a-f]{8}';/);
  assert.match(r.text, /pathname\.includes\('\/api\/'\)\) return/);
  assert.ok(!fs.existsSync(path.join(__dirname, "..", "public", "sw.js")), "no hand-written public/sw.js: family-core generates it");
});

test("unknown API paths are a JSON 404, not the page", async () => {
  const r = await j("/api/nope");
  assert.strictEqual(r.status, 404);
  assert.deepStrictEqual(r.body, { error: "no such endpoint" });
});
