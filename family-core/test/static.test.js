const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { express } = require("./deps");
const S = require("../static");

function site() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fc-st-"));
  fs.mkdirSync(path.join(root, "public"));
  fs.mkdirSync(path.join(root, "shared"));
  fs.writeFileSync(path.join(root, "public", "index.html"), "<h1>hi</h1>");
  fs.writeFileSync(path.join(root, "public", ".secret"), "nope");
  fs.writeFileSync(path.join(root, ".env"), "KEY=1");            // in the app folder, NOT in public
  fs.writeFileSync(path.join(root, "shared", "family.css"), "body{}");
  const app = express();
  S.mount(app, express, { root: path.join(root), sharedDir: path.join(root, "shared") });
  app.use((req, res) => res.status(404).send("nf"));
  return new Promise((r) => { const srv = app.listen(0, () => r({ srv, base: `http://127.0.0.1:${srv.address().port}` })); });
}

test("serves public/ and /_shared with private,no-cache; nothing else from the app folder", async () => {
  const { srv, base } = await site();
  try {
    const home = await fetch(base + "/");
    assert.strictEqual(home.status, 200);
    assert.strictEqual(home.headers.get("cache-control"), "private, no-cache");
    const css = await fetch(base + "/_shared/family.css");
    assert.strictEqual(css.status, 200);
    assert.strictEqual(css.headers.get("cache-control"), "private, no-cache");
    for (const p of ["/.env", "/.secret", "/../.env", "/%2e%2e/.env", "/public/.secret"]) assert.strictEqual((await fetch(base + p)).status, 404, p);
  } finally { srv.close(); }
});

test("SHARED_DIR from the environment is used when no sharedDir is given", () => {
  process.env.SHARED_DIR = "/tmp/somewhere";
  const calls = [];
  const fake = { use: (...a) => calls.push(a) };
  const r = S.mount(fake, { static: () => () => {} }, { root: "/x/app" });
  assert.strictEqual(r.shared, "/tmp/somewhere");
  assert.strictEqual(calls[0][0], "/_shared", "mounted first");
  delete process.env.SHARED_DIR;
});

test("allowlist serves only the named files", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fc-al-"));
  fs.writeFileSync(path.join(dir, "index.html"), "ok");
  fs.writeFileSync(path.join(dir, "server.js"), "secret");
  const app = express();
  app.use(S.allowlist(express, dir, ["index.html"]));
  app.use((req, res) => res.status(404).send("nf"));
  const srv = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  try {
    const base = `http://127.0.0.1:${srv.address().port}`;
    assert.strictEqual((await fetch(base + "/index.html")).status, 200);
    for (const p of ["/server.js", "/..%2fserver.js", "/index.html/../server.js"]) assert.strictEqual((await fetch(base + p)).status, 404, p);
  } finally { srv.close(); }
});
