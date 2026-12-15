const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { createPush } = require("../src/push");

function setup(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "push-"));
  const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const saFile = path.join(dir, "sa.json");
  if (opts.sa !== false) fs.writeFileSync(saFile, JSON.stringify({ project_id: "proj", client_email: "x@proj.iam.gserviceaccount.example", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) }));
  const calls = [];
  const fetchImpl = async (url, o) => {
    calls.push({ url: String(url), o });
    if (String(url).includes("oauth2")) return { ok: true, status: 200, json: async () => ({ access_token: "AT", expires_in: 3600 }) };
    const tok = JSON.parse(o.body).message.token;
    if (opts.dead && opts.dead.includes(tok)) return { ok: false, status: 404, json: async () => ({ error: { status: "NOT_FOUND" } }) };
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const p = createPush({ dataDir: dir, saFile, fetchImpl, isPerson: (e) => e.endsWith("@gmail.example") });
  return { p, calls, dir };
}
const T1 = "a".repeat(30), T2 = "b".repeat(30);

test("only family emails can register; bad tokens refused", () => {
  const { p } = setup();
  assert.equal(p.register("stranger@evil.example", T1).status, 403);
  assert.equal(p.register("alex@gmail.example", "short").status, 400);
  assert.equal(p.register("Alex@Gmail.example", T1).status, 200);
  assert.equal(p.count("alex@gmail.example"), 1);
});

test("a token moves to its newest owner and re-registering does not duplicate", () => {
  const { p } = setup();
  p.register("alex@gmail.example", T1); p.register("alex@gmail.example", T1);
  assert.equal(p.count("alex@gmail.example"), 1);
  p.register("sam@gmail.example", T1);
  assert.equal(p.count("alex@gmail.example"), 0);
  assert.equal(p.count("sam@gmail.example"), 1);
});

test("send goes to that person's phones through FCM with title, body and a hub link only", async () => {
  const { p, calls } = setup();
  p.register("alex@gmail.example", T1); p.register("alex@gmail.example", T2); p.register("sam@gmail.example", "c".repeat(30));
  const r = await p.send({ to: "alex@gmail.example", title: "Grammy", body: "No check-in", link: "https://apps.family.example/grammy/" });
  assert.equal(r.sent, 2);
  const fcm = calls.filter((c) => c.url.includes("fcm.googleapis.com"));
  assert.equal(fcm.length, 2);
  const m = JSON.parse(fcm[0].o.body).message;
  assert.deepEqual(m.data, { title: "Grammy", body: "No check-in", link: "https://apps.family.example/grammy/" });
  assert.equal(fcm[0].o.headers.Authorization, "Bearer AT");
  const r2 = await p.send({ to: "alex@gmail.example", title: "x", link: "https://evil.com/" });
  assert.equal(JSON.parse(calls.filter((c) => c.url.includes("fcm")).pop().o.body).message.data.link, undefined);
  assert.equal(r2.sent, 2);
});

test("a dead token is removed; no phone or no key sends nothing and says why", async () => {
  const { p } = setup({ dead: [T1] });
  p.register("alex@gmail.example", T1); p.register("alex@gmail.example", T2);
  const r = await p.send({ to: "alex@gmail.example", title: "t" });
  assert.equal(r.sent, 1); assert.equal(r.removed, 1); assert.equal(p.count("alex@gmail.example"), 1);
  assert.match((await p.send({ to: "nobody@gmail.example", title: "t" })).skipped, /no phone/);
  const none = setup({ sa: false });
  none.p.register("alex@gmail.example", T1);
  const r3 = await none.p.send({ to: "alex@gmail.example", title: "t" });
  assert.equal(r3.sent, 0); assert.match(r3.skipped, /not configured/);
  assert.equal(none.calls.length, 0);
});

test("caller token is made once and compared exactly; send needs a title", async () => {
  const { p } = setup();
  const t = p.callerToken();
  assert.equal(t.length, 64); assert.equal(p.callerToken(), t);
  assert.ok(p.tokenOk(t)); assert.ok(!p.tokenOk("x")); assert.ok(!p.tokenOk(""));
  assert.equal((await p.send({ to: "alex@gmail.example" })).status, 400);
});

test("AN2-4: a push carries the app key (letters and digits only) so the phone can use that app's channel", async () => {
  const { p, calls } = setup();
  p.register("alex@gmail.example", T1);
  await p.send({ to: "alex@gmail.example", title: "Chore", app: "chores" });
  await p.send({ to: "alex@gmail.example", title: "Bad", app: "../x;y" });
  const bodies = calls.filter((c) => c.url.includes("fcm.googleapis.com")).map((c) => JSON.parse(c.o.body).message.data);
  assert.equal(bodies[0].app, "chores");
  assert.equal(bodies[1].app, undefined);
});

test("AN-3: a push carries the urgency (urgent / normal / low only) so the phone picks its channel", async () => {
  const { p, calls } = setup();
  p.register("alex@gmail.example", T1);
  for (const u of ["urgent", "normal", "low", "LOUD", undefined]) await p.send({ to: "alex@gmail.example", title: "t", urgency: u });
  const got = calls.filter((c) => c.url.includes("fcm.googleapis.com")).map((c) => JSON.parse(c.o.body).message.data.urgency);
  assert.deepEqual(got, ["urgent", "normal", "low", undefined, undefined]);
});

test("AN-2: a rotated token replaces the old one at once, only in the same person's list", () => {
  const { p } = setup();
  const T3 = "c".repeat(30);
  p.register("alex@gmail.example", T1); p.register("sam@gmail.example", T2);
  assert.equal(p.register("alex@gmail.example", T3, "phone", T1).status, 200);
  assert.deepEqual(p._read().phones["alex@gmail.example"].map((x) => x.token), [T3]);
  p.register("alex@gmail.example", T1, "phone", T2);      // someone else's token is not touched
  assert.equal(p.count("sam@gmail.example"), 1);
  p.register("alex@gmail.example", T1, "phone", "junk");  // a bad replaces value is ignored
  assert.equal(p.count("alex@gmail.example"), 2);
});
