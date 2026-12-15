const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { express } = require("./deps");
const SW = require("../sw");

function pub() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fc-sw-"));
  fs.writeFileSync(path.join(dir, "index.html"), "<h1>a</h1>");
  fs.writeFileSync(path.join(dir, "app.js"), "console.log(1)");
  fs.mkdirSync(path.join(dir, "sub"));
  fs.writeFileSync(path.join(dir, "sub", "x.css"), "a{}");
  return dir;
}
const opts = (dir) => ({ publicDir: dir, name: "demo", shell: ["./", "index.html", "app.js"] });

test("the cache name carries a content hash, stable until a file in public/ changes", () => {
  const dir = pub();
  const a = SW.build(opts(dir));
  assert.match(a, /const CACHE = 'demo-[0-9a-f]{8}';/);
  assert.strictEqual(SW.build(opts(dir)), a, "same content, same worker");
  fs.writeFileSync(path.join(dir, "app.js"), "console.log(2)");
  assert.notStrictEqual(SW.build(opts(dir)), a);
  const h = SW.contentHash(dir);
  fs.writeFileSync(path.join(dir, "sw.js"), "// anything");
  assert.strictEqual(SW.contentHash(dir), h, "sw.js itself is not part of the hash");
  fs.writeFileSync(path.join(dir, "sub", "x.css"), "a{color:red}");
  assert.notStrictEqual(SW.contentHash(dir), h, "files in sub-folders count");
});

test("check() fails when public/ changed after sw.js was written, passes after a rebuild", () => {
  const dir = pub();
  assert.strictEqual(SW.check({ publicDir: dir }).ok, false, "no sw.js yet");
  SW.write(opts(dir));
  assert.strictEqual(SW.check({ publicDir: dir }).ok, true);
  fs.appendFileSync(path.join(dir, "index.html"), "<p>new</p>");
  const r = SW.check({ publicDir: dir });
  assert.strictEqual(r.ok, false);
  assert.match(r.reason, /rebuild/);
  SW.write(opts(dir));
  assert.strictEqual(SW.check({ publicDir: dir }).ok, true);
  fs.writeFileSync(path.join(dir, "sw.js"), "const CACHE='old-v8'");
  assert.match(SW.check({ publicDir: dir }).reason, /not generated/);
});

test("the worker keeps today's behaviour: network-first, no redirects cached, old caches deleted, API never kept by default", () => {
  const dir = pub();
  const s = SW.build(opts(dir));
  assert.match(s, /fetch\(e\.request, \{ cache: 'no-cache' \}\)/);
  assert.match(s, /r\.ok && r\.type === 'basic'/);
  assert.match(s, /k\.startsWith\('demo-'\) && k !== CACHE/);
  assert.match(s, /url\.pathname\.includes\('\/api\/'\)\) return;/);
  assert.doesNotMatch(SW.build({ ...opts(dir), cacheApi: true }), /includes\('\/api\/'\)/);
  new Function("self", "caches", "location", "URL", s)({ addEventListener() {}, skipWaiting() {}, clients: {} }, {}, { origin: "http://x" }, URL);   // parses and runs its top level
});

test("handler() serves the generated worker as JavaScript with no-cache and refreshes when public/ changes", async () => {
  const dir = pub();
  const app = express();
  app.get("/sw.js", SW.handler(opts(dir)));
  const srv = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  try {
    const url = `http://127.0.0.1:${srv.address().port}/sw.js`;
    const r1 = await fetch(url);
    assert.strictEqual(r1.status, 200);
    assert.match(r1.headers.get("content-type"), /javascript/);
    assert.strictEqual(r1.headers.get("cache-control"), "private, no-cache");
    const t1 = await r1.text();
    fs.writeFileSync(path.join(dir, "app.js"), "console.log('changed, longer')");
    const t2 = await (await fetch(url)).text();
    assert.notStrictEqual(t1.match(/demo-[0-9a-f]{8}/)[0], t2.match(/demo-[0-9a-f]{8}/)[0]);
  } finally { srv.close(); }
});

test("a Range request is never handled, and skip: leaves named path endings to the browser", () => {
  const dir = pub();
  const withSkip = SW.build({ publicDir: dir, name: "x", skip: ["/audio"] });
  assert.match(withSkip, /headers\.has\('range'\)/);
  assert.match(withSkip, /endsWith\("\/audio"\)/);
  const plain = SW.build({ publicDir: dir, name: "x" });
  assert.match(plain, /headers\.has\('range'\)/);
  assert.doesNotMatch(plain, /endsWith\(/);
});
