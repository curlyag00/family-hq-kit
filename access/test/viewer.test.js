// CR-8 (2026-12-07): the signed viewer. Keys are made in a temp folder; nothing touches the real access\ files.
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viewer-test-"));
const { make } = require("../make-viewer-keys");
make(dir);
process.env.PARKER_VIEWER_PUBKEYS = [path.join(dir, "access", "viewer-sign.pub"), path.join(dir, "access", "assistant-sign.pub")].join(";");
process.env.PARKER_VIEWER_CONFIG = path.join(dir, "viewer.json");
fs.writeFileSync(process.env.PARKER_VIEWER_CONFIG, JSON.stringify({ mode: "report" }));
const V = require("../viewer");

const hubKey = crypto.createPrivateKey(fs.readFileSync(path.join(dir, "Hub", "data", "viewer-sign.key")));
const asstKey = crypto.createPrivateKey(fs.readFileSync(path.join(dir, "Assistant", "data", "viewer-sign.key")));
const keys = V.publicKeys();
const now = Math.floor(Date.now() / 1000);
const ALEX = "alex@example.com";

test("the key script makes both pairs and never overwrites without --rotate", () => {
  assert.strictEqual(keys.length, 2);
  const before = fs.readFileSync(path.join(dir, "access", "viewer-sign.pub"), "utf8");
  make(dir);
  assert.strictEqual(fs.readFileSync(path.join(dir, "access", "viewer-sign.pub"), "utf8"), before);
});

test("valid from either key", () => {
  assert.strictEqual(V.judge(V.sign(hubKey, ALEX, now), ALEX, keys, now).verdict, "ok");
  assert.strictEqual(V.judge(V.sign(asstKey, "Alex@Example.com", now), "alex@example.com ", keys, now).verdict, "ok");
});

test("expired, from the future", () => {
  assert.deepStrictEqual(V.judge(V.sign(hubKey, ALEX, now - 61), ALEX, keys, now).reason, "expired");
  assert.strictEqual(V.judge(V.sign(hubKey, ALEX, now - 59), ALEX, keys, now).verdict, "ok");
  assert.strictEqual(V.judge(V.sign(hubKey, ALEX, now + 30), ALEX, keys, now).reason, "from the future");
});

test("a key we do not know", () => {
  const stranger = crypto.generateKeyPairSync("ed25519").privateKey;
  const r = V.judge(V.sign(stranger, ALEX, now), ALEX, keys, now);
  assert.deepStrictEqual([r.verdict, r.reason], ["bad", "bad signature"]);
});

test("a tampered email, or a header email that differs", () => {
  const [, ts, sig] = V.sign(hubKey, "kid@example.com", now).split("|");
  assert.strictEqual(V.judge(`${ALEX}|${ts}|${sig}`, ALEX, keys, now).reason, "bad signature");                 // swapped the signed email
  assert.strictEqual(V.judge(V.sign(hubKey, "kid@example.com", now), ALEX, keys, now).reason, "signed email differs from the header");
  assert.strictEqual(V.judge("garbage", ALEX, keys, now).reason, "not a signature");
});

test("missing: unsigned with an email, anonymous without", () => {
  assert.strictEqual(V.judge("", ALEX, keys, now).verdict, "unsigned");
  assert.strictEqual(V.judge("", "", keys, now).verdict, "anonymous");
});

test("report mode returns the plain header and counts; enforce trusts only a good signature", () => {
  const file = path.join(dir, "rep.json");
  const rep = V.reporter(file, { everyMs: 1e9 });
  const req = (h) => ({ headers: Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v])), url: "/api/x?q=1" });
  assert.strictEqual(V.viewerEmail(req({ "Cf-Access-Authenticated-User-Email": "Kid@Example.com" }), { report: rep }), "Kid@Example.com");
  const signedReq = req({ "Cf-Access-Authenticated-User-Email": ALEX, "X-Parker-Viewer": V.sign(hubKey, ALEX) });
  assert.strictEqual(V.viewerEmail(signedReq, { report: rep }), ALEX);
  V.viewerEmail(signedReq, { report: rep });                                       // judged once per request
  V.viewerEmail(req({}), { report: rep });
  rep.flush();
  const j = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepStrictEqual(j.counts, { unsigned: 1, ok: 1, anonymous: 1 });
  assert.strictEqual(j.problems[0].path, "/api/x");
  fs.writeFileSync(process.env.PARKER_VIEWER_CONFIG, JSON.stringify({ mode: "enforce", pad: "x" }));
  assert.strictEqual(V.viewerEmail(req({ "Cf-Access-Authenticated-User-Email": "Kid@Example.com" })), "");
  assert.strictEqual(V.viewerEmail(req({ "Cf-Access-Authenticated-User-Email": ALEX, "X-Parker-Viewer": V.sign(hubKey, ALEX) })), ALEX);
  fs.writeFileSync(process.env.PARKER_VIEWER_CONFIG, JSON.stringify({ mode: "report" }));
});

test("the signer: headers for a call, restamp for a proxy (a forged incoming header is dropped)", () => {
  const s = V.signer(path.join(dir, "Hub", "data", "viewer-sign.key"));
  const h = s.headers(ALEX);
  assert.strictEqual(V.judge(h["X-Parker-Viewer"], h["Cf-Access-Authenticated-User-Email"], keys).verdict, "ok");
  assert.deepStrictEqual(s.headers(""), {});
  const forged = { "cf-access-authenticated-user-email": ALEX, "X-Parker-Viewer": "forged|1|x" };
  s.restamp(forged);
  assert.ok(!("X-Parker-Viewer" in forged));
  assert.strictEqual(V.judge(forged["x-parker-viewer"], ALEX, keys).verdict, "ok");
  const anon = { "x-parker-viewer": V.sign(hubKey, ALEX) };                          // no email: a passed-through signature is removed
  s.restamp(anon);
  assert.ok(!("x-parker-viewer" in anon));
  const none = V.signer(path.join(dir, "missing.key"));
  assert.deepStrictEqual(none.headers(ALEX), { "Cf-Access-Authenticated-User-Email": ALEX });
});

// ------------------------------------------------------------------ step 3 (2026-12-14): shared vectors, per-app modes, middleware
test("the shared vectors (viewer.py checks the same file)", () => {
  const vec = JSON.parse(fs.readFileSync(path.join(__dirname, "viewer-vectors.json"), "utf8"));
  const vkeys = vec.pubkeys.map((p) => crypto.createPublicKey(p));
  for (const c of vec.cases) {
    const r = V.judge(c.signed, c.plain, vkeys, vec.now);
    assert.strictEqual(r.verdict, c.verdict, c.name);
    assert.strictEqual(r.reason, c.reason, c.name);
  }
});

test("per-app modes: an app's line in modes, else mode", () => {
  fs.writeFileSync(process.env.PARKER_VIEWER_CONFIG, JSON.stringify({ mode: "report", modes: { Grades: "enforce", house: "nonsense" } }));
  assert.strictEqual(V.mode("grades"), "enforce");
  assert.strictEqual(V.mode("house"), "report");
  assert.strictEqual(V.mode(), "report");
  const kid = { headers: { "cf-access-authenticated-user-email": "kid@example.com" }, url: "/" };
  assert.strictEqual(V.viewerEmail({ ...kid, headers: { ...kid.headers } }, { app: "grades" }), "");
  assert.strictEqual(V.viewerEmail({ ...kid, headers: { ...kid.headers } }, { app: "house" }), "kid@example.com");
  assert.strictEqual(V.viewerEmail({ ...kid, headers: { ...kid.headers } }, { report: V.reporter(path.join(dir, "g.json"), { app: "grades" }) }), "");
  fs.writeFileSync(process.env.PARKER_VIEWER_CONFIG, JSON.stringify({ mode: "report" }));
});

test("middleware: report counts and leaves the header; enforce removes an unsigned email; never refuses", () => {
  const dataDir = path.join(dir, "appdata");
  const run = (mw, h) => { const req = { headers: { ...h }, url: "/api/y" }; let called = false; mw(req, {}, () => { called = true; }); assert.ok(called); return req; };
  const mw = V.forApp("house", dataDir);
  const kid = { "cf-access-authenticated-user-email": "kid@example.com" };
  assert.strictEqual(run(mw, kid).headers["cf-access-authenticated-user-email"], "kid@example.com");
  const ray = run(mw, { ...kid, "cf-ray": "abc" });
  assert.match(ray.parkerViewer.reason, /straight from Cloudflare/);
  run(mw, { "cf-access-authenticated-user-email": ALEX, "x-parker-viewer": V.sign(hubKey, ALEX) });
  run(mw, {});
  fs.writeFileSync(process.env.PARKER_VIEWER_CONFIG, JSON.stringify({ mode: "report", modes: { house: "enforce" }, pad: "xx" }));
  assert.ok(!("cf-access-authenticated-user-email" in run(mw, kid).headers));
  const ok = run(mw, { "cf-access-authenticated-user-email": ALEX, "x-parker-viewer": V.sign(hubKey, ALEX) });
  assert.strictEqual(ok.headers["cf-access-authenticated-user-email"], ALEX);
  fs.writeFileSync(process.env.PARKER_VIEWER_CONFIG, JSON.stringify({ mode: "report" }));
  const skip = V.middleware(null, { app: "house", skip: () => true });
  assert.strictEqual(run(skip, kid).parkerViewer, undefined);
  // the counter file names the app's mode
  const rep = V.reporter(path.join(dataDir, "viewer-report.json"), { app: "house", everyMs: 1e9 });
  rep.flush();
  const j = JSON.parse(fs.readFileSync(path.join(dataDir, "viewer-report.json"), "utf8"));
  assert.strictEqual(j.mode, "report");
});
