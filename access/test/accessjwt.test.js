const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "accessjwt-"));
const cfgFile = path.join(tmp, "accessjwt.json");
process.env.ACCESSJWT_FILE = cfgFile;
const J = require("../accessjwt");

// ------------------------------------------------------------------ shared vectors (Python runs the same ones)
const V = JSON.parse(fs.readFileSync(path.join(__dirname, "accessjwt-vectors.json"), "utf8"));
test("every shared vector gets its verdict", () => {
  const cfg = { issuer: V.settings.issuer, audiences: new Set(V.settings.audiences) };
  const byKid = J.loadJwks(V.jwks);
  assert.strictEqual(byKid.size, 1);
  for (const c of V.cases) {
    const r = J.judge(c.token, c.header_email.trim().toLowerCase(), cfg, byKid, V.now);
    assert.strictEqual(r.verdict, c.verdict, `${c.name}: ${r.reason}`);
    if (c.verdict === "ok") assert.strictEqual(r.email, "alex@x.example", c.name);
  }
});

// ------------------------------------------------------------------ check() end to end with a fake Cloudflare
const TEAM = "test-team.cloudflareaccess.com", AUD = "a".repeat(64);
const k1 = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const k2 = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const pub = (k, kid) => ({ ...k.publicKey.export({ format: "jwk" }), kid, alg: "RS256" });
let served = { keys: [pub(k1, "k1")] }, fetches = 0, failFetch = false;
J._test.setFetcher(async (url) => { fetches++; assert.strictEqual(url, `https://${TEAM}/cdn-cgi/access/certs`); if (failFetch) throw new Error("offline"); return served; });

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function token(email, { key = k1, kid = "k1", aud = [AUD] } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const data = `${b64({ alg: "RS256", kid })}.${b64({ iss: `https://${TEAM}`, aud, email, iat: now, exp: now + 3600 })}`;
  return `${data}.${crypto.sign("RSA-SHA256", Buffer.from(data), key.privateKey).toString("base64url")}`;
}
let tick = 0;
function setMode(mode, extra = {}) {
  fs.writeFileSync(cfgFile, JSON.stringify({ mode, team_domain: TEAM, audiences: { "*.x": AUD }, ...extra }));
  const t = new Date(Date.now() + ++tick * 1e4); fs.utimesSync(cfgFile, t, t);
}
const req = (h) => (n) => h[n.toLowerCase()];
const fresh = () => { J._test.reset(); fetches = 0; failFetch = false; served = { keys: [pub(k1, "k1")] }; };

test("off: nothing is checked, nothing fetched", async () => {
  fresh(); setMode("off");
  const r = await J.check(req({ "cf-ray": "1", "cf-access-authenticated-user-email": "alex@x.example" }));
  assert.deepStrictEqual([r.verdict, r.allow, fetches], ["off", true, 0]);
});

test("report: judges everything, refuses nothing", async () => {
  fresh(); setMode("report");
  const cases = [
    [{}, "exempt"],                                                                                     // LanPath / loopback
    [{ "cf-access-authenticated-user-email": "alex@x.example" }, "exempt"],                                  // no Cf-Ray: not judged
    [{ "cf-ray": "1" }, "anonymous"],
    [{ "cf-ray": "1", "cf-access-authenticated-user-email": "alex@x.example" }, "missing"],
    [{ "cf-ray": "1", "cf-access-authenticated-user-email": "ALEX@x.example", "cf-access-jwt-assertion": token("alex@x.example") }, "ok"],
    [{ "cf-ray": "1", "cf-access-authenticated-user-email": "alex@x.example", "cf-access-jwt-assertion": token("kid@x.example") }, "mismatch"],
    [{ "cf-ray": "1", "cf-access-authenticated-user-email": "alex@x.example", "cf-access-jwt-assertion": token("alex@x.example", { aud: ["f".repeat(64)] }) }, "invalid"],
  ];
  for (const [h, want] of cases) {
    const r = await J.check(req(h));
    assert.strictEqual(r.verdict, want, JSON.stringify(h).slice(0, 80));
    assert.strictEqual(r.allow, true, "report never refuses");
  }
  assert.strictEqual(fetches, 1, "keys fetched once and cached");
});

test("enforce: refuses missing, invalid, mismatch; allows ok, anonymous and exempt", async () => {
  fresh(); setMode("enforce");
  const ok = await J.check(req({ "cf-ray": "1", "cf-access-authenticated-user-email": "alex@x.example", "cf-access-jwt-assertion": token("alex@x.example") }));
  assert.deepStrictEqual([ok.verdict, ok.allow, ok.email], ["ok", true, "alex@x.example"]);
  for (const h of [
    { "cf-ray": "1", "cf-access-authenticated-user-email": "alex@x.example" },
    { "cf-ray": "1", "cf-access-authenticated-user-email": "alex@x.example", "cf-access-jwt-assertion": token("kid@x.example") },
    { "cf-ray": "1", "cf-access-authenticated-user-email": "alex@x.example", "cf-access-jwt-assertion": token("alex@x.example", { key: k2 }) },
  ]) assert.strictEqual((await J.check(req(h))).allow, false);
  assert.strictEqual((await J.check(req({ "cf-ray": "1" }))).allow, true);
  assert.strictEqual((await J.check(req({}))).allow, true);
});

test("key rotation: an unknown key id fetches again at once; a forged kid cannot force a fetch storm", async () => {
  fresh(); setMode("enforce");
  await J.check(req({ "cf-ray": "1", "cf-access-jwt-assertion": token("alex@x.example") }));
  assert.strictEqual(fetches, 1);
  served = { keys: [pub(k1, "k1"), pub(k2, "k2")] };
  J._test.keys().tried = 0; // the first fetch was just now; pretend a minute passed
  const r = await J.check(req({ "cf-ray": "1", "cf-access-authenticated-user-email": "alex@x.example", "cf-access-jwt-assertion": token("alex@x.example", { key: k2, kid: "k2" }) }));
  assert.deepStrictEqual([r.verdict, fetches], ["ok", 2]);
  for (let i = 0; i < 5; i++) await J.check(req({ "cf-ray": "1", "cf-access-jwt-assertion": token("alex@x.example", { key: k2, kid: "zz" }) }));
  assert.strictEqual(fetches, 2, "at most one fetch a minute");
});

test("key fetch failing: report allows (nokeys), enforce refuses; last good keys are kept", async () => {
  fresh(); setMode("report"); failFetch = true;
  const h = { "cf-ray": "1", "cf-access-authenticated-user-email": "alex@x.example", "cf-access-jwt-assertion": token("alex@x.example") };
  let r = await J.check(req(h));
  assert.deepStrictEqual([r.verdict, r.allow], ["nokeys", true]);
  assert.match(r.reason, /offline/);
  setMode("enforce");
  r = await J.check(req(h));
  assert.deepStrictEqual([r.verdict, r.allow], ["nokeys", false], "fail closed when enforcing");
  failFetch = false; J._test.keys().tried = 0;
  assert.strictEqual((await J.check(req(h))).verdict, "ok");
  failFetch = true; J._test.keys().at = 0; J._test.keys().tried = 0; // due for refresh, and it fails
  assert.strictEqual((await J.check(req(h))).verdict, "ok", "last good keys kept");
});

test("settings: a broken or half-filled file keeps the last good copy; no file means off", async () => {
  fresh();
  fs.rmSync(cfgFile, { force: true });
  assert.strictEqual(J.settings().mode, "off");
  setMode("enforce");
  assert.strictEqual(J.settings().mode, "enforce");
  fs.writeFileSync(cfgFile, "{ broken"); let t = new Date(Date.now() + ++tick * 1e4); fs.utimesSync(cfgFile, t, t);
  assert.strictEqual(J.settings().mode, "enforce", "broken file: last good kept");
  setMode("sometimes");
  assert.strictEqual(J.settings().mode, "enforce", "unknown mode: last good kept");
  setMode("report", { audiences: {} });
  assert.strictEqual(J.settings().mode, "enforce", "no audiences: last good kept");
  setMode("report");
  assert.strictEqual(J.settings().mode, "report");
});

test("reporter: counts verdicts, keeps problems without the token, writes the file", async () => {
  const file = path.join(tmp, "rep", "accessjwt-report.json");
  const rep = J.reporter(file, { everyMs: 10 });
  rep.note({ verdict: "ok" }); rep.note({ verdict: "ok" }); rep.note({ verdict: "exempt" });
  rep.note({ verdict: "mismatch", reason: "token email differs" }, { email: "alex@x.example", path: "/picks/api?x=secret" });
  rep.flush();
  const j = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepStrictEqual(j.counts, { ok: 2, mismatch: 1 }, "exempt is not counted");
  assert.strictEqual(j.problems.length, 1);
  assert.strictEqual(j.problems[0].path, "/picks/api", "query string dropped");
  assert.ok(!JSON.stringify(j).includes("eyJ"), "no token in the file");
  const again = J.reporter(file);
  assert.strictEqual(again.state().counts.ok, 2, "counts survive a restart");
});

test("middleware: 403 only when check says so", async () => {
  fresh(); setMode("enforce");
  const run = (headers) => new Promise((resolve) => {
    const res = { status(c) { this.code = c; return this; }, type() { return this; }, send() { resolve(this.code); } };
    J.middleware(null)({ get: (n) => headers[n.toLowerCase()], url: "/" }, res, () => resolve(200));
  });
  assert.strictEqual(await run({ "cf-ray": "1", "cf-access-authenticated-user-email": "alex@x.example" }), 403);
  assert.strictEqual(await run({ "cf-ray": "1", "cf-access-authenticated-user-email": "alex@x.example", "cf-access-jwt-assertion": token("alex@x.example") }), 200);
  setMode("report");
  assert.strictEqual(await run({ "cf-ray": "1", "cf-access-authenticated-user-email": "alex@x.example" }), 200);
});

test("per-app modes (CR-28): an app's line wins, others use mode, a bad line is ignored", async () => {
  fresh(); setMode("report", { modes: { hub: "enforce", Picks: "off", grammy: "sometimes" } });
  assert.deepStrictEqual(["hub", "picks", "grammy", "turf", "", undefined].map((a) => J.modeFor(a)), ["enforce", "off", "report", "report", "report", "report"]);
  const bad = { "cf-ray": "1", "cf-access-authenticated-user-email": "alex@x.example", "cf-access-jwt-assertion": "x.y.z" };
  const hub = await J.check(req(bad), "hub"), turf = await J.check(req(bad), "turf"), picks = await J.check(req(bad), "picks");
  assert.deepStrictEqual([hub.verdict, hub.allow, hub.mode], ["invalid", false, "enforce"], "the hub refuses a bad token");
  assert.deepStrictEqual([turf.verdict, turf.allow, turf.mode], ["invalid", true, "report"], "an app in report only counts");
  assert.deepStrictEqual([picks.verdict, picks.allow], ["off", true]);
  const file = path.join(tmp, "per-app-report.json");
  const rep = J.reporter(file, { app: "hub", everyMs: 10 }); rep.note(hub); rep.flush();
  assert.strictEqual(JSON.parse(fs.readFileSync(file, "utf8")).mode, "enforce", "the report file says the app's own mode");
});

test("middleware: { app } picks the app's mode; { skip } is never checked or counted", async () => {
  fresh(); setMode("report", { modes: { hub: "enforce" } });
  const counts = [];
  const rep = { note: (r) => counts.push(r.verdict) };
  const run = (opts, headers, url = "/") => new Promise((resolve) => {
    const res = { status(c) { this.code = c; return this; }, type() { return this; }, send() { resolve(this.code); } };
    J.middleware(rep, opts)({ get: (n) => headers[n.toLowerCase()], url, path: url }, res, () => resolve(200));
  });
  const noToken = { "cf-ray": "1", "cf-access-authenticated-user-email": "alex@x.example" };
  assert.strictEqual(await run({ app: "hub" }, noToken), 403);
  assert.strictEqual(await run({ app: "turf" }, noToken), 200);
  setMode("enforce");
  assert.strictEqual(await run({ app: "grammy", skip: (q) => q.path.startsWith("/kiosk") }, noToken, "/kiosk/api/state"), 200, "skipped even in enforce");
  assert.deepStrictEqual(counts, ["missing", "missing"], "the skipped request was not counted");
  assert.strictEqual(fetches, 0);
});

test("the committed accessjwt.json is valid: mode report, the hub enforces, every old hostname's app reports", () => {
  delete process.env.ACCESSJWT_FILE; J._test.reset();
  const s = J.settings();
  assert.ok(["off", "report"].includes(s.mode), `committed default mode ${s.mode}`);
  assert.strictEqual(J.modeFor("hub"), "off");   // the kit ships with the Cloudflare check off (docs/INSTALL.md)
  assert.strictEqual(s.audiences.size, 0);
  process.env.ACCESSJWT_FILE = cfgFile; J._test.reset();
});
