/* WebSockets through the hub (2026-12-01, Games Face-off on two phones): only apps with websocket: true, prefix stripped, the viewer's
   access applied, the app's refusal passed on, and bytes flow both ways once the app has switched protocols. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubws-"));
process.env.HEALTH_FILE = path.join(tmp, "health.json");
process.env.MEDIA_FILE = path.join(tmp, "media.json");
process.env.CALENDAR_KEY_FILE = path.join(tmp, "no-key.json");
process.env.INBOX_DIR = path.join(tmp, "inbox");
process.env.PEOPLE_FILE = path.join(tmp, "people.json");
fs.writeFileSync(process.env.PEOPLE_FILE, JSON.stringify({ people: [
  { email: "alex@example.com", name: "Alex", level: "private" },
  { email: "kid@example.com", name: "Kid", level: "kid" },
] }));

let hub, port, appSrv;
const seen = [];
const open = new Set();   // upgraded sockets are not closed by closeAllConnections: the test ends them itself
test.before(async () => {
  // a tiny app: switches protocols on /ws (echoing what it got, tagged with the path and the viewer), refuses /no with 401
  appSrv = http.createServer((req, res) => res.end("plain"));
  appSrv.on("upgrade", (req, socket) => {
    open.add(socket); socket.on("close", () => open.delete(socket));
    seen.push({ url: req.url, host: req.headers["x-forwarded-host"], prefix: req.headers["x-forwarded-prefix"], email: req.headers["cf-access-authenticated-user-email"] });
    if (req.url !== "/ws") { socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 4\r\n\r\nnope"); return; }
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nX-Test: yes\r\n\r\n");
    socket.on("data", (d) => socket.write(`echo:${d}`));
  });
  await new Promise((r) => appSrv.listen(0, "127.0.0.1", r));
  const target = `http://127.0.0.1:${appSrv.address().port}`;
  const apps = require("../src/apps");
  apps.length = 0;
  apps.push({ key: "live", name: "Live", target, private: false, websocket: true });
  apps.push({ key: "secret", name: "Secret", target, private: true, websocket: true });
  apps.push({ key: "plain", name: "Plain", target, private: false });
  const { app, onUpgrade } = require("../src/server");
  hub = http.createServer(app).on("upgrade", onUpgrade);
  await new Promise((r) => hub.listen(0, "127.0.0.1", r));
  port = hub.address().port;
});
test.after(() => { for (const s of open) s.destroy(); hub.close(); hub.closeAllConnections?.(); appSrv.close(); appSrv.closeAllConnections?.(); });

// open an upgrade request; resolves { status, socket?, headers, body }
function upgrade(p, email, extra = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: "127.0.0.1", port, path: p, headers: { Connection: "Upgrade", Upgrade: "websocket", Host: "apps.example", ...(email ? { "Cf-Access-Authenticated-User-Email": email } : {}), ...extra } });
    r.on("upgrade", (res, socket) => resolve({ status: res.statusCode, socket, headers: res.headers }));
    r.on("response", (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => resolve({ status: res.statusCode, body: b, headers: res.headers })); });
    r.on("error", reject);
    r.setTimeout(3000, () => r.destroy(new Error("timeout")));
    r.end();
  });
}

test("an opted-in app's WebSocket passes through with the prefix stripped and bytes both ways", async () => {
  const u = await upgrade("/live/ws", "kid@example.com");
  assert.strictEqual(u.status, 101);
  assert.strictEqual(u.headers["x-test"], "yes");
  const got = new Promise((r) => u.socket.once("data", (d) => r(String(d))));
  u.socket.write("hi");
  assert.strictEqual(await got, "echo:hi");
  u.socket.destroy();
  const s = seen[seen.length - 1];
  assert.deepStrictEqual(s, { url: "/ws", host: "apps.example", prefix: "/live", email: "kid@example.com" });
});

test("the app's refusal is passed on", async () => {
  const u = await upgrade("/live/no", "kid@example.com");
  assert.strictEqual(u.status, 401);
});

test("a private app's socket is refused to a kid, allowed to Alex", async () => {
  const before = seen.length;
  assert.strictEqual((await upgrade("/secret/ws", "kid@example.com")).status, 403);
  assert.strictEqual(seen.length, before, "the app never saw the refused request");
  const u = await upgrade("/secret/ws", "alex@example.com");
  assert.strictEqual(u.status, 101);
  u.socket.destroy();
});

test("apps without websocket: true, unknown apps and non-WebSocket upgrades get 404", async () => {
  assert.strictEqual((await upgrade("/plain/ws", "alex@example.com")).status, 404);
  assert.strictEqual((await upgrade("/nope/ws", "alex@example.com")).status, 404);
  assert.strictEqual((await upgrade("/live/ws", "alex@example.com", { Upgrade: "h2c" })).status, 404);
});

test("an app that is down gives 502, not a hang", async () => {
  const apps = require("../src/apps");
  apps.push({ key: "down", name: "Down", target: "http://127.0.0.1:9", private: false, websocket: true });
  assert.strictEqual((await upgrade("/down/ws", "alex@example.com")).status, 502);
});
