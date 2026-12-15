/* An app that refuses, or never answers, gets a friendly page for browsers and plain text for everything else (ENHANCEMENTS Q4). */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const http = require("http");
const net = require("net");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubdown-"));
process.env.HEALTH_FILE = path.join(tmp, "health.json");
process.env.MEDIA_FILE = path.join(tmp, "media.json");
process.env.CALENDAR_KEY_FILE = path.join(tmp, "no-key.json");
process.env.INBOX_DIR = path.join(tmp, "inbox");
process.env.PROXY_FIRST_BYTE_MS = "300";
process.env.PROXY_IDLE_MS = "400";

let hub, base, hung, deadPort, odd;
test.before(async () => {
  hung = net.createServer(() => {});                       // accepts, never answers
  await new Promise((r) => hung.listen(0, "127.0.0.1", r));
  const s = net.createServer(); await new Promise((r) => s.listen(0, "127.0.0.1", r));
  deadPort = s.address().port; await new Promise((r) => s.close(r));   // a port nobody listens on
  odd = http.createServer((req, res) => {                  // HB2-9: headers and a first chunk, then either nothing for ever or a cut connection
    res.writeHead(200, { "Content-Type": "text/plain", "Content-Length": "1000" });
    res.write("first chunk");
    if (req.url.startsWith("/cut")) setTimeout(() => res.socket.destroy(), 50);
  });
  await new Promise((r) => odd.listen(0, "127.0.0.1", r));
  const apps = require("../src/apps");
  apps.length = 0;
  apps.push({ key: "odd", name: "Odd", target: `http://127.0.0.1:${odd.address().port}`, private: false });
  apps.push({ key: "dead", name: "Dead <App>", target: `http://127.0.0.1:${deadPort}`, private: false });
  apps.push({ key: "hung", name: "Hung", target: `http://127.0.0.1:${hung.address().port}`, private: false });
  const { app } = require("../src/server");
  hub = app.listen(0);
  await new Promise((r) => hub.once("listening", r));
  base = `http://127.0.0.1:${hub.address().port}`;
});
test.after(() => { hub.close(); odd.close(); odd.closeAllConnections?.(); hung.close(); hung.closeAllConnections?.(); });

const get = async (p, accept) => { const r = await fetch(base + p, { headers: accept ? { accept } : {} }); return { status: r.status, type: r.headers.get("content-type"), text: await r.text() }; };

test("refused connection: styled page for a browser, escaped name", async () => {
  const r = await get("/dead/", "text/html");
  assert.equal(r.status, 502);
  assert.match(r.type, /html/);
  assert.match(r.text, /isn't answering/);
  assert.ok(!r.text.includes("<App>"));
});
test("refused connection: plain text for API callers", async () => {
  const r = await get("/dead/api/x", "application/json");
  assert.equal(r.status, 502);
  assert.match(r.type, /text\/plain/);
});
test("an app that never answers is cut off after the first-byte timeout", async () => {
  const t = Date.now();
  const r = await get("/hung/", "text/html");
  assert.equal(r.status, 502);
  assert.match(r.text, /ETIMEDOUT/);
  assert.ok(Date.now() - t < 5000);
});

test("HB2-9: an answer that stalls after its headers is cut after the idle time and counted", async () => {
  const { proxyStats } = require("../src/server");
  const before = proxyStats.idle_timeouts;
  const r = await fetch(base + "/odd/stall");
  assert.equal(r.status, 200);
  await assert.rejects(r.text());                                   // the body never completes: the hub cut it
  assert.equal(proxyStats.idle_timeouts, before + 1);
  assert.equal(proxyStats.last.app, "odd");
});

test("HB2-9: an upstream that dies mid-stream is counted, not silent", async () => {
  const { proxyStats } = require("../src/server");
  const before = proxyStats.midstream_errors;
  const r = await fetch(base + "/odd/cut");
  await assert.rejects(r.text());
  assert.equal(proxyStats.midstream_errors, before + 1);
});
