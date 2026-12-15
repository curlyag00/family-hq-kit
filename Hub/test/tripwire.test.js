/* Tripwire (2026-12-12): the Tech page's "Approve allow-list" goes through the hub to Tripwire's local API. Alex only, same origin. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const http = require("http");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubtripwire-"));
process.env.HEALTH_FILE = path.join(tmp, "data", "health.json");
process.env.MEDIA_FILE = path.join(tmp, "media.json");
process.env.CALENDAR_KEY_FILE = path.join(tmp, "no-key.json");
process.env.INBOX_DIR = path.join(tmp, "inbox");
process.env.PROBLEM_LOG_FILE = path.join(tmp, "data", "problem-log.json");

const ALEX = { "Cf-Access-Authenticated-User-Email": "alex@example.com" };
const KID = { "Cf-Access-Authenticated-User-Email": "kid@example.com" };

test("POST /_hub/tripwire/allow: Alex only, same origin, addresses only; passed to Tripwire and its answer passed back", async () => {
  const { app } = require("../src/server");
  const seen = [];
  const tw = http.createServer((req, res) => {
    let b = ""; req.on("data", (d) => { b += d; });
    req.on("end", () => {
      seen.push({ url: req.url, body: JSON.parse(b), fwd: Object.keys(req.headers).filter((h) => h.startsWith("x-forwarded") || h.startsWith("cf-")) });
      const ips = JSON.parse(b).ips;
      res.writeHead(ips.includes("10.20.4.200") ? 400 : 200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(ips.includes("10.20.4.200") ? { error: "Not on the proposed list: 10.20.4.200" } : { ok: true, phase: "armed", allow: ips.map((ip) => ({ ip })) }));
    });
  });
  await new Promise((r) => tw.listen(0, "127.0.0.1", r));
  const srv = app.listen(0);
  await new Promise((r) => srv.once("listening", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const post = (body, headers = ALEX) => fetch(`${base}/_hub/tripwire/allow`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  try {
    app.locals.tripwireUrl = `http://127.0.0.1:${tw.address().port}`;
    assert.strictEqual((await post({ ips: ["10.20.4.59"] }, KID)).status, 403);
    assert.strictEqual((await post({ ips: ["10.20.4.59"] }, {})).status, 403, "no sign-in");
    assert.strictEqual((await post({ ips: ["10.20.4.59"] }, { ...ALEX, Origin: "https://evil.example" })).status, 403);
    assert.strictEqual((await post({ ips: "10.20.4.59" })).status, 400);
    assert.strictEqual((await post({ ips: ["<script>"] })).status, 400);
    assert.strictEqual(seen.length, 0, "nothing reached Tripwire yet");

    let r = await post({ ips: ["10.20.4.59", "10.20.4.1"] });
    assert.strictEqual(r.status, 200);
    assert.strictEqual((await r.json()).phase, "armed");
    assert.deepStrictEqual(seen[0], { url: "/api/allow", body: { ips: ["10.20.4.59", "10.20.4.1"] }, fwd: [] }, "a direct local call, no proxy headers");
    r = await post({ ips: ["10.20.4.200"] });
    assert.strictEqual(r.status, 400);
    assert.match((await r.json()).error, /Not on the proposed list/);

    await new Promise((res) => tw.close(res));
    r = await post({ ips: [] });
    assert.strictEqual(r.status, 502);
  } finally { srv.close(); tw.close(); }
});

test("the Tech page draws the proposal with tick boxes and an Approve button", () => {
  const page = fs.readFileSync(path.join(__dirname, "..", "public", "tech", "index.html"), "utf8");
  assert.match(page, /tripwire_proposal/);
  assert.match(page, /data-tw-approve/);
  assert.match(page, /\/_hub\/tripwire\/allow/);
});
