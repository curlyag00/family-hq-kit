// viewer.gate (CR-3, 2026-12-07): the app's own second lock behind the hub. Temp people file (testkit), a throwaway Express app.
const test = require("node:test");
const assert = require("node:assert");
const kit = require("../testkit");
kit.setup({ prefix: "viewer-test-" });
const express = require("./deps").express;
const { gate } = require("../viewer");

function makeApp(opts) {
  const app = express();
  app.get("/healthz", (req, res) => res.json({ ok: true }));
  app.use(gate(opts));
  app.all(/.*/, (req, res) => res.json({ ok: true, path: req.path }));
  return app;
}
const E = kit.EMAILS;
let srvs = [];
async function start(app) { const s = app.listen(0, "127.0.0.1"); await new Promise((r) => s.once("listening", r)); srvs.push(s); return `http://127.0.0.1:${s.address().port}`; }
test.after(() => srvs.forEach((s) => s.close()));
const code = async (base, p, { as, method = "GET" } = {}) => (await fetch(base + p, { method, headers: as ? { "Cf-Access-Authenticated-User-Email": as } : {} })).status;

test("private: Alex in, Sam / a kid / a stranger out, everywhere behind the gate", async () => {
  const base = await start(makeApp({ level: "private", machine: ["GET /api/summary", "/api/runner/"] }));
  assert.strictEqual(await code(base, "/api/deals", { as: E.alex }), 200);
  assert.strictEqual(await code(base, "/api/deals", { as: "ALEX@example.com " }), 200, "case and spaces do not matter");
  for (const who of [E.sam, E.zoe, E.stranger]) {
    assert.strictEqual(await code(base, "/api/deals", { as: who }), 403, who);
    assert.strictEqual(await code(base, "/api/watches", { as: who, method: "POST" }), 403, who);
    assert.strictEqual(await code(base, "/api/summary", { as: who }), 403, "a machine route is not a back door for a signed-in viewer");
  }
  assert.strictEqual(await code(base, "/healthz"), 200);
});

test("no viewer: only the machine routes pass", async () => {
  const base = await start(makeApp({ level: "private", machine: ["GET /api/summary", "/api/runner/"] }));
  assert.strictEqual(await code(base, "/api/summary"), 200);
  assert.strictEqual(await code(base, "/api/summary", { method: "POST" }), 403, "exact entries name the method");
  assert.strictEqual(await code(base, "/api/runner/price-check/claim", { method: "POST" }), 200, "a prefix passes any method (the route checks its own token)");
  for (const p of ["/api/deals", "/api/summaryx", "/", "/api/runner"]) assert.strictEqual(await code(base, p), 403, p);
});

test("adult: Alex and Sam in, a kid out", async () => {
  const base = await start(makeApp({ level: "adult" }));
  assert.strictEqual(await code(base, "/x", { as: E.alex }), 200);
  assert.strictEqual(await code(base, "/x", { as: E.sam }), 200);
  assert.strictEqual(await code(base, "/x", { as: E.zoe }), 403);
});
