const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const http = require("http");
const { createPush } = require("../src/push");
const { createDoor } = require("../src/pushdoor");

const ALEX = "alex@example.com";
function setup({ phones = true, key = true, senders = "127.0.0.1,::1" } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "door-"));
  const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const saFile = path.join(dir, "sa.json");
  if (key) fs.writeFileSync(saFile, JSON.stringify({ project_id: "proj", client_email: "x@proj.iam.gserviceaccount.example", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) }));
  const sent = [];
  const fetchImpl = async (url, o) => {
    if (String(url).includes("oauth2")) return { ok: true, status: 200, json: async () => ({ access_token: "AT", expires_in: 3600 }) };
    sent.push(JSON.parse(o.body).message);
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const pushes = createPush({ dataDir: dir, saFile, fetchImpl, isPerson: () => true });
  if (phones) pushes.register(ALEX, "a".repeat(30));
  pushes.register("sam@gmail.example", "m".repeat(30));
  return { pushes, dir, sent, door: createDoor({ pushes, dataDir: dir, senders }) };
}
function post(server, p, body, headers = {}, method = "POST") {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? "" : JSON.stringify(body);
    const req = http.request({ host: "127.0.0.1", port: server.address().port, path: p, method, headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data), ...headers } }, (res) => {
      let t = ""; res.on("data", (c) => (t += c)); res.on("end", () => resolve({ status: res.statusCode, json: (() => { try { return JSON.parse(t); } catch { return null; } })() }));
    });
    req.on("error", reject); req.end(data);
  });
}
async function withDoor(s, fn) {
  const server = http.createServer(s.door).listen(0, "127.0.0.1");
  await new Promise((r) => server.on("listening", r));
  try { await fn(server, fs.readFileSync(path.join(s.dir, "door-secret.txt"), "utf8").trim()); } finally { server.close(); }
}

test("the door pushes to Alex only, with title, body, link and tag", async () => {
  const s = setup();
  await withDoor(s, async (srv, secret) => {
    const r = await post(srv, "/push", { title: "Door left open", body: "Door 2", link: "https://apps.family.example/smarthome/", tag: "door-2", to: "sam@gmail.example" }, { "X-Push-Door-Secret": secret });
    assert.equal(r.status, 200); assert.equal(r.json.sent, 1);
    assert.equal(s.sent.length, 1, "only Alex's phone, even though the body named someone else");
    assert.deepEqual(s.sent[0].data, { title: "Door left open", body: "Door 2", link: "https://apps.family.example/smarthome/", tag: "door-2" });
  });
});

test("wrong or missing secret, wrong path or method, wrong sender: nothing is sent", async () => {
  const s = setup();
  await withDoor(s, async (srv, secret) => {
    assert.equal((await post(srv, "/push", { title: "x" })).status, 403);
    assert.equal((await post(srv, "/push", { title: "x" }, { "X-Push-Door-Secret": "0".repeat(64) })).status, 403);
    assert.equal((await post(srv, "/push", { title: "x" }, { "X-Push-Door-Secret": secret }, "GET")).status, 404);
    assert.equal((await post(srv, "/other", { title: "x" }, { "X-Push-Door-Secret": secret })).status, 404);
    assert.equal((await post(srv, "/_hub/push/send", { title: "x" }, { "X-Push-Door-Secret": secret })).status, 404);
    assert.equal(s.sent.length, 0);
  });
  const stranger = setup({ senders: "10.20.4.59" });
  await withDoor(stranger, async (srv, secret) => {
    assert.equal((await post(srv, "/push", { title: "x" }, { "X-Push-Door-Secret": secret })).status, 403);
    assert.equal(stranger.sent.length, 0);
  });
});

test("not delivered is a non-200 so Home Assistant can fall back, and the Tech page learns about it", async () => {
  const s = setup({ key: false });
  await withDoor(s, async (srv, secret) => {
    const r = await post(srv, "/push", { title: "Vacuum needs help", body: "stuck" }, { "X-Push-Door-Secret": secret });
    assert.equal(r.status, 502); assert.equal(r.json.ok, false); assert.match(r.json.error, /not configured/);
    const st = s.pushes.status();
    assert.equal(st.last_fail.title, "Vacuum needs help"); assert.equal(st.last_fail.source, "home-assistant"); assert.match(st.last_fail.reason, /not configured/);
    assert.equal(st.last_ok, undefined);
    assert.equal((await post(srv, "/push", { body: "no title" }, { "X-Push-Door-Secret": secret })).status, 400);
  });
});

test("a delivered push is recorded as the last good one; a bad tag is dropped", async () => {
  const s = setup();
  await withDoor(s, async (srv, secret) => {
    await post(srv, "/push", { title: "Washer", body: "done", tag: "bad tag!" }, { "X-Push-Door-Secret": secret });
    assert.equal(s.sent[0].data.tag, undefined);
    assert.equal(s.pushes.status().last_ok.title, "Washer");
  });
});

test("the hourly cap counts delivered pushes only, so retries through an outage do not use it up", async () => {
  const none = setup({ key: false });
  for (let i = 0; i < 70; i++) assert.equal((await none.pushes.send({ to: ALEX, title: "x" })).sent, 0);
  const ok = setup();
  for (let i = 0; i < 60; i++) assert.equal((await ok.pushes.send({ to: ALEX, title: "x" })).sent, 1);
  const over = await ok.pushes.send({ to: ALEX, title: "x" });
  assert.equal(over.status, 429);
  assert.match(ok.pushes.status().last_fail.reason, /Too many/);
});

test("the door secret is made once and kept", () => {
  const s = setup();
  const f = path.join(s.dir, "door-secret.txt");
  const a = fs.readFileSync(f, "utf8");
  createDoor({ pushes: s.pushes, dataDir: s.dir });
  assert.equal(fs.readFileSync(f, "utf8"), a);
  assert.match(a.trim(), /^[0-9a-f]{64}$/);
});

test("the door answers 200 when the hub kept a push quiet on purpose, so HA does not fall back", async () => {
  const { createNotify } = require("../src/notify");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "door-q-"));
  const pushes = { send: async () => ({ status: 200, sent: 1 }) };
  const night = Date.parse("2026-07-15T23:30:00-05:00");   // quiet time (23:00-05:00 Central): a low push is held, not sent
  const door = createDoor({ pushes: createNotify({ pushes, dataDir: dir, now: () => night }), dataDir: dir, senders: "127.0.0.1,::1" });
  const srv = require("http").createServer(door); await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const secret = fs.readFileSync(path.join(dir, "door-secret.txt"), "utf8").trim();
  const r = await fetch(`http://127.0.0.1:${srv.address().port}/push`, { method: "POST", headers: { "Content-Type": "application/json", "X-Push-Door-Secret": secret }, body: JSON.stringify({ title: "x", urgency: "low" }) });
  srv.close();
  assert.equal(r.status, 200);
});

test("Home Assistant may pick the laundry and fridge alert kinds, nothing else (2026-12-11, fridge 2026-12-14)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "door-"));
  const kinds = [];
  const fake = { send: async (o) => { kinds.push(o.kind); return { status: 200, sent: 1 }; } };
  await withDoor({ door: createDoor({ pushes: fake, dataDir: dir, senders: "127.0.0.1,::1" }), dir }, async (srv, secret) => {
    for (const kind of ["laundry", "fridge", "tech", undefined, "home-assistant"]) {
      assert.equal((await post(srv, "/push", { title: "Washer done", body: "x", kind }, { "X-Push-Door-Secret": secret })).status, 200);
    }
  });
  assert.deepEqual(kinds, ["laundry", "fridge", "home-assistant", "home-assistant", "home-assistant"]);
});
