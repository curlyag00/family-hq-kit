// CR-18 (2026-12-08): owned() = the shared uploader for ONE files table with several kinds of owner (House, Remodel).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Database, express } = require("./deps");
const U = require("../uploads");

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);
const PDF = Buffer.from("%PDF-1.4\n" + "x".repeat(100));
const DOCX = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(100, 3)]);
const EXE = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(300, 0x90)]);

async function setup(opts = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fc-owned-"));
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE items (id INTEGER PRIMARY KEY); CREATE TABLE lines (line_id TEXT PRIMARY KEY);
    CREATE TABLE files (id INTEGER PRIMARY KEY AUTOINCREMENT, owner_type TEXT NOT NULL, owner_id, filename TEXT NOT NULL, mime TEXT NOT NULL,
      size INTEGER NOT NULL, stored_name TEXT NOT NULL UNIQUE, uploaded_at TEXT NOT NULL DEFAULT (datetime('now')));
    INSERT INTO items (id) VALUES (1); INSERT INTO lines (line_id) VALUES ('119-CTOP');`);
  const dir = path.join(root, "files");
  const files = U.owned({ express, db, dir, owners: {
    item: (id) => db.prepare("SELECT 1 FROM items WHERE id=?").get(id),
    line: (id) => db.prepare("SELECT 1 FROM lines WHERE line_id=?").get(id),
    project: null,
  }, idOf: (type, raw) => (type === "item" ? Number(raw) : String(raw || "project")), ...opts });
  const app = express();
  files.mount(app);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  const srv = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const up = (q, type, body) => fetch(`${base}/api/files?${q}`, { method: "POST", headers: type ? { "Content-Type": type } : {}, body });
  return { srv, base, db, files, up, dir, root };
}

test("owned: an .exe renamed .pdf is refused (415); a photo and a PDF upload and come back as they were", async (t) => {
  const s = await setup();
  t.after(() => { s.srv.close(); fs.rmSync(s.root, { recursive: true, force: true }); });
  let r = await s.up("owner_type=item&owner_id=1&filename=manual.pdf", "application/pdf", EXE);
  assert.strictEqual(r.status, 415);
  assert.match((await r.json()).error, /not really a PDF/);
  r = await s.up("owner_type=item&owner_id=1&filename=setup.exe", "application/x-msdownload", EXE);
  assert.strictEqual(r.status, 415);
  assert.strictEqual(fs.readdirSync(s.dir).length, 0, "nothing refused reaches the disk");
  for (const [name, type, body] of [["front.jpg", "image/jpeg", JPEG], ["manual.pdf", "application/pdf", PDF]]) {
    r = await s.up(`owner_type=item&owner_id=1&filename=${name}`, type, body);
    assert.strictEqual(r.status, 201, name);
    const { id } = await r.json();
    const g = await fetch(`${s.base}/api/files/${id}`);
    assert.strictEqual(g.status, 200);
    assert.strictEqual(g.headers.get("content-type"), type);
    assert.match(g.headers.get("content-disposition"), /^inline; filename\*=UTF-8''/);
    assert.strictEqual(g.headers.get("x-content-type-options"), "nosniff");
    assert.ok(Buffer.from(await g.arrayBuffer()).equals(body));
  }
  const row = s.db.prepare("SELECT * FROM files WHERE filename='front.jpg'").get();
  assert.match(row.stored_name, /^\d+-[0-9a-f]{16}\.jpg$/, "random stored name, extension from the type");
  assert.strictEqual(row.owner_type, "item");
  assert.strictEqual(row.owner_id, 1);
});

test("owned: owner checks; text ids and a parent-less owner; per-owner cap", async (t) => {
  const s = await setup({ maxPerParent: 2 });
  t.after(() => { s.srv.close(); fs.rmSync(s.root, { recursive: true, force: true }); });
  assert.strictEqual((await s.up("owner_type=house&owner_id=1&filename=a.jpg", "image/jpeg", JPEG)).status, 400);
  assert.strictEqual((await s.up("owner_type=item&owner_id=9&filename=a.jpg", "image/jpeg", JPEG)).status, 404);
  assert.strictEqual((await s.up("owner_type=item&owner_id=x&filename=a.jpg", "image/jpeg", JPEG)).status, 404);
  assert.strictEqual((await s.up("owner_type=line&owner_id=NOPE&filename=a.jpg", "image/jpeg", JPEG)).status, 404);
  assert.strictEqual((await s.up("owner_type=line&owner_id=119-CTOP&filename=a.jpg", "image/jpeg", JPEG)).status, 201);
  assert.strictEqual((await s.up("owner_type=project&filename=plan.pdf", "application/pdf", PDF)).status, 201);
  assert.strictEqual(s.db.prepare("SELECT owner_id FROM files WHERE owner_type='project'").pluck().get(), "project");
  assert.strictEqual((await s.up("owner_type=item&owner_id=1&filename=1.jpg", "image/jpeg", JPEG)).status, 201);
  assert.strictEqual((await s.up("owner_type=item&owner_id=1&filename=2.jpg", "image/jpeg", JPEG)).status, 201);
  const third = await s.up("owner_type=item&owner_id=1&filename=3.jpg", "image/jpeg", JPEG);
  assert.strictEqual(third.status, 400);
  assert.match((await third.json()).error, /already has 2 files/);
  assert.deepStrictEqual(s.files.list("item", 1).map((f) => f.filename), ["1.jpg", "2.jpg"]);
  s.files.removeFor("item", 1);
  assert.strictEqual(fs.readdirSync(s.dir).length, 2, "only item 1's two files left the disk");
});

test("owned: Word files only where allowed, checked as a zip; no Content-Type = the extension decides, bytes still checked", async (t) => {
  const plain = await setup();
  t.after(() => { plain.srv.close(); fs.rmSync(plain.root, { recursive: true, force: true }); });
  assert.strictEqual((await plain.up("owner_type=item&owner_id=1&filename=s.docx", U.DOCX, DOCX)).status, 415, "House: no Word files");
  const s = await setup({ types: U.WITH_DOCX });
  t.after(() => { s.srv.close(); fs.rmSync(s.root, { recursive: true, force: true }); });
  let r = await s.up("owner_type=line&owner_id=119-CTOP&filename=schedule.docx", U.DOCX, DOCX);
  assert.strictEqual(r.status, 201);
  const g = await fetch(`${s.base}/api/files/${(await r.json()).id}`);
  assert.strictEqual(g.headers.get("content-type"), "application/octet-stream", "a Word file downloads, never opens in place");
  assert.match(g.headers.get("content-disposition"), /^attachment;/);
  assert.strictEqual((await s.up("owner_type=line&owner_id=119-CTOP&filename=x.docx", U.DOCX, EXE)).status, 415);
  r = await s.up("owner_type=line&owner_id=119-CTOP&filename=photo.JPG", "application/octet-stream", JPEG);
  assert.strictEqual(r.status, 201, "octet-stream + .JPG = a photo");
  r = await s.up("owner_type=line&owner_id=119-CTOP&filename=photo.jpg", "", EXE);
  assert.strictEqual(r.status, 415, "the extension never excuses the bytes");
});

test("owned: a row stored before the rules (any type) still downloads, as an attachment unless it is a photo or PDF", async (t) => {
  const s = await setup();
  t.after(() => { s.srv.close(); fs.rmSync(s.root, { recursive: true, force: true }); });
  fs.mkdirSync(s.dir, { recursive: true });
  fs.writeFileSync(path.join(s.dir, "1700000000000-aaaaaaaaaaaaaaaa.html"), "<script>alert(1)</script>");
  fs.writeFileSync(path.join(s.dir, "1700000000000-bbbbbbbbbbbbbbbb.pdf"), PDF);
  s.db.prepare("INSERT INTO files (id, owner_type, owner_id, filename, mime, size, stored_name) VALUES (7, 'item', 1, 'notes.html', 'text/html', 25, '1700000000000-aaaaaaaaaaaaaaaa.html')").run();
  s.db.prepare("INSERT INTO files (id, owner_type, owner_id, filename, mime, size, stored_name) VALUES (8, 'item', 1, 'old.pdf', 'application/pdf', ?, '1700000000000-bbbbbbbbbbbbbbbb.pdf')").run(PDF.length);
  let g = await fetch(`${s.base}/api/files/7`);
  assert.strictEqual(g.status, 200);
  assert.strictEqual(g.headers.get("content-type"), "application/octet-stream");
  assert.match(g.headers.get("content-disposition"), /^attachment;/);
  assert.strictEqual(await g.text(), "<script>alert(1)</script>");
  g = await fetch(`${s.base}/api/files/8`);
  assert.strictEqual(g.headers.get("content-type"), "application/pdf");
  assert.ok(Buffer.from(await g.arrayBuffer()).equals(PDF));
  assert.strictEqual((await fetch(`${s.base}/api/files/8`, { method: "DELETE" })).status, 200);
  assert.ok(!fs.existsSync(path.join(s.dir, "1700000000000-bbbbbbbbbbbbbbbb.pdf")));
});
