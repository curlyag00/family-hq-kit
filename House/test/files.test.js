// CR-18 (2026-12-08): House's files (things, projects, decisions) go through family-core/uploads.js owned().
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.HOUSE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "house-files-test-"));
process.env.HOUSE_STORMS = "off";
const { app } = require("../src/server");
const { db, FILES_DIR } = require("../src/db");

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 7)]);
const PDF = Buffer.from("%PDF-1.4\nmanual\n");
const EXE = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(300, 0x90)]);

let base, srv;
test.before(async () => { srv = app.listen(0); await new Promise((r) => srv.once("listening", r)); base = `http://127.0.0.1:${srv.address().port}`; });
test.after(() => { srv.close(); db.close(); try { fs.rmSync(process.env.HOUSE_DATA_DIR, { recursive: true, force: true }); } catch { /* a timer may still hold it */ } });

const newItem = async () => (await (await fetch(`${base}/api/items`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Oven" }) })).json()).id;
const up = (q, type, body) => fetch(`${base}/api/files?${q}`, { method: "POST", headers: { "Content-Type": type }, body });

test("an .exe renamed .pdf is refused with 415 and never reaches the disk", async () => {
  const id = await newItem();
  const before = fs.readdirSync(FILES_DIR).length;
  const r = await up(`owner_type=item&owner_id=${id}&filename=manual.pdf`, "application/pdf", EXE);
  assert.strictEqual(r.status, 415);
  assert.match((await r.json()).error, /not really a PDF/);
  const r2 = await up(`owner_type=item&owner_id=${id}&filename=setup.exe`, "application/octet-stream", EXE);
  assert.strictEqual(r2.status, 415, "no type and an .exe name: refused");
  assert.strictEqual(fs.readdirSync(FILES_DIR).length, before);
  assert.strictEqual(db.prepare("SELECT COUNT(*) FROM files WHERE owner_id=?").pluck().get(id), 0);
});

test("a photo and a PDF upload and download as before; they show on the thing", async () => {
  const id = await newItem();
  for (const [name, type, body] of [["plate.jpg", "image/jpeg", JPEG], ["manual.pdf", "application/pdf", PDF]]) {
    const r = await up(`owner_type=item&owner_id=${id}&filename=${name}`, type, body);
    assert.strictEqual(r.status, 201, name);
    const fid = (await r.json()).id;
    const g = await fetch(`${base}/api/files/${fid}`);
    assert.strictEqual(g.status, 200);
    assert.strictEqual(g.headers.get("content-type"), type);
    assert.match(g.headers.get("content-disposition"), /^inline;/);
    assert.ok(Buffer.from(await g.arrayBuffer()).equals(body));
  }
  const item = await (await fetch(`${base}/api/items/${id}`)).json();
  assert.deepStrictEqual(item.files.map((f) => f.filename), ["plate.jpg", "manual.pdf"]);
  assert.strictEqual((await up("owner_type=project&owner_id=999999&filename=a.pdf", "application/pdf", PDF)).status, 404);
  assert.strictEqual((await up("owner_type=expense&owner_id=1&filename=a.pdf", "application/pdf", PDF)).status, 400, "expenses take no files any more (no route used them)");
});

test("a file stored before the change still downloads (a Word file, any name), as an attachment", async () => {
  const id = await newItem();
  // The old route stored any type under the name's own extension; this is such a row, written the way it wrote them.
  const stored = "1760000000000-0123456789abcdef.docx";
  const bytes = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(64, 1)]);
  fs.writeFileSync(path.join(FILES_DIR, stored), bytes);
  const fid = Number(db.prepare("INSERT INTO files (owner_type, owner_id, filename, mime, size, stored_name) VALUES ('item', ?, 'Warranty card.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ?, ?)").run(id, bytes.length, stored).lastInsertRowid);
  const g = await fetch(`${base}/api/files/${fid}`);
  assert.strictEqual(g.status, 200);
  assert.strictEqual(g.headers.get("content-type"), "application/octet-stream");
  assert.match(g.headers.get("content-disposition"), /^attachment; filename\*=UTF-8''Warranty%20card\.docx/);
  assert.ok(Buffer.from(await g.arrayBuffer()).equals(bytes));
  // Deleting the thing still removes it (the trash moves files by owner).
  await fetch(`${base}/api/items/${id}`, { method: "DELETE" });
  assert.strictEqual((await fetch(`${base}/api/files/${fid}`)).status, 404);
});
