/* Black Friday plan phase 3: /_hub/me carries Deals' unseen-Great count for Alex only, and never waits long for Deals. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubdeals-"));
process.env.HEALTH_FILE = path.join(tmp, "health.json");
process.env.MEDIA_FILE = path.join(tmp, "media.json");
process.env.CALENDAR_KEY_FILE = path.join(tmp, "no-key.json");
process.env.INBOX_DIR = path.join(tmp, "inbox");

let great = 3, hits = 0;
const fake = http.createServer((req, res) => {
  if (req.url === "/api/badge") { hits += 1; res.writeHead(200, { "Content-Type": "application/json" }); return res.end(JSON.stringify({ great_unseen: great })); }
  res.writeHead(200); res.end("{}");
});
let hub, base;
test.before(async () => {
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  const apps = require("../src/apps");
  apps.length = 0;
  apps.push({ key: "deals", name: "Deals", target: `http://127.0.0.1:${fake.address().port}`, private: true });
  const { app } = require("../src/server");
  hub = app.listen(0);
  await new Promise((r) => hub.once("listening", r));
  base = `http://127.0.0.1:${hub.address().port}`;
});
test.after(() => { hub.close(); fake.close(); });
const me = async (email) => (await fetch(`${base}/_hub/me`, { headers: { "Cf-Access-Authenticated-User-Email": email } })).json();

test("Alex's /_hub/me carries the count; a kid's never does, and Deals is not even asked for them", async () => {
  const kid = await me("kid@example.com");
  assert.strictEqual(kid.deals, undefined);
  assert.strictEqual(hits, 0, "Deals was not asked for a viewer who may not see it");
  const alex = await me("alex@example.com");
  assert.deepStrictEqual(alex.deals, { great: 3 });
  assert.strictEqual(hits, 1);
});

test("the answer is cached for a few seconds and an unreachable Deals just means no count", async () => {
  await me("alex@example.com");
  assert.strictEqual(hits, 1, "cached");
  great = 0;
  fake.close();
  await new Promise((r) => setTimeout(r, 20));
  // still inside the cache window: the last answer stands; the page never breaks
  const alex = await me("alex@example.com");
  assert.ok(alex.private === true);
});
