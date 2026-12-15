/* The hub checks Cloudflare's signed login token against the email header (audit M2b). The verifier itself is tested in
   C:\Apps\access\test; this proves the hub wires it in front of everything, and that report never refuses. */
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubjwt-"));
const cfg = path.join(tmp, "accessjwt.json");
process.env.ACCESSJWT_FILE = cfg;
process.env.ACCESSJWT_REPORT = path.join(tmp, "report.json");
process.env.HEALTH_FILE = path.join(tmp, "health.json");
process.env.CALENDAR_KEY_FILE = path.join(tmp, "no-key.json");
process.env.INBOX_DIR = path.join(tmp, "inbox");

const TEAM = "test-team.cloudflareaccess.com", AUD = "a".repeat(64);
const key = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const J = require(path.join(__dirname, "..", "..", "access", "accessjwt"));
J._test.setFetcher(async () => ({ keys: [{ ...key.publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256" }] }));
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function token(email) {
  const now = Math.floor(Date.now() / 1000);
  const data = `${b64({ alg: "RS256", kid: "k1" })}.${b64({ iss: `https://${TEAM}`, aud: [AUD], email, iat: now, exp: now + 600 })}`;
  return `${data}.${crypto.sign("RSA-SHA256", Buffer.from(data), key.privateKey).toString("base64url")}`;
}
let n = 0;
function mode(m, modes) {
  fs.writeFileSync(cfg, JSON.stringify({ mode: m, team_domain: TEAM, audiences: { x: AUD }, ...(modes ? { modes } : {}) }));
  const t = new Date(Date.now() + ++n * 1e4); fs.utimesSync(cfg, t, t);
}

let hub, base;
test.before(async () => {
  mode("enforce");
  const { app } = require("../src/server");
  hub = app.listen(0);
  await new Promise((r) => hub.once("listening", r));
  base = `http://127.0.0.1:${hub.address().port}`;
});
test.after(() => hub.close());

const me = (h) => fetch(base + "/_hub/me", { headers: h }).then(async (r) => ({ status: r.status, body: r.status === 200 ? await r.json() : await r.text() }));
const ALEX = "alex@example.com";

test("enforce: a forged email header through Cloudflare is refused; a real token passes", async () => {
  mode("enforce");
  const forged = await me({ "cf-ray": "1", "cf-access-authenticated-user-email": ALEX });
  assert.strictEqual(forged.status, 403);
  assert.match(forged.body, /Sign-in could not be confirmed/);
  const wrong = await me({ "cf-ray": "1", "cf-access-authenticated-user-email": ALEX, "cf-access-jwt-assertion": token("kid@x.example") });
  assert.strictEqual(wrong.status, 403);
  const real = await me({ "cf-ray": "1", "cf-access-authenticated-user-email": ALEX, "cf-access-jwt-assertion": token(ALEX) });
  assert.strictEqual(real.status, 200);
  assert.strictEqual(real.body.private, true);
});

test("per-app mode (CR-28): the file says report, its hub line says enforce: the hub refuses a bad token", async () => {
  mode("report", { hub: "enforce", picks: "report" });
  const bad = await me({ "cf-ray": "1", "cf-access-authenticated-user-email": ALEX, "cf-access-jwt-assertion": "x.y.z" });
  assert.strictEqual(bad.status, 403);
  const real = await me({ "cf-ray": "1", "cf-access-authenticated-user-email": ALEX, "cf-access-jwt-assertion": token(ALEX) });
  assert.strictEqual(real.status, 200);
  mode("enforce", { hub: "report" });
  assert.strictEqual((await me({ "cf-ray": "1", "cf-access-authenticated-user-email": ALEX })).status, 200, "the hub line wins over mode");
});

test("no Cf-Ray (LanPath, loopback) is never judged, even in enforce", async () => {
  mode("enforce");
  assert.strictEqual((await me({})).status, 200);
  assert.strictEqual((await fetch(base + "/healthz")).status, 200);
});

test("report: refuses nothing, counts the forged header", async () => {
  mode("report");
  const r = await me({ "cf-ray": "1", "cf-access-authenticated-user-email": ALEX });
  assert.strictEqual(r.status, 200);
  await me({ "cf-ray": "1", "cf-access-authenticated-user-email": ALEX, "cf-access-jwt-assertion": token(ALEX) });
  require("../src/server").jwtReport.flush();
  const j = JSON.parse(fs.readFileSync(process.env.ACCESSJWT_REPORT, "utf8"));
  assert.strictEqual(j.mode, "report");
  assert.ok(j.counts.missing >= 1 && j.counts.ok >= 1, JSON.stringify(j.counts));
  assert.strictEqual(j.problems[0].verdict, "missing");
  assert.strictEqual(j.problems[0].path, "/_hub/me");
  assert.ok(!JSON.stringify(j).includes("eyJ"), "never a token in the file");
});
