const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Database, express } = require("./deps");
const U = require("../uploads");

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(50, 2)]);
const PDF = Buffer.from("%PDF-1.4\n" + "x".repeat(100));

async function setup(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fc-up-"));
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE parent (id INTEGER PRIMARY KEY);
    CREATE TABLE files (id INTEGER PRIMARY KEY AUTOINCREMENT, parent_id INTEGER NOT NULL REFERENCES parent(id) ON DELETE CASCADE,
      filename TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, stored_name TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    INSERT INTO parent (id) VALUES (1), (2);`);
  const app = express();
  const files = U.make({ express, db, dir: path.join(dir, "receipts"), parentCol: "parent_id", ...opts.make });
  files.mount(app, { parentExists: (id) => db.prepare("SELECT 1 FROM parent WHERE id=?").get(id), guard: opts.guard });
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  const srv = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const up = (q, type, body) => fetch(`${base}/api/files?${q}`, { method: "POST", headers: { "Content-Type": type }, body });
  return { srv, base, db, files, up, dir: path.join(dir, "receipts") };
}

test("sniff(): the first bytes must match the claimed type", () => {
  assert.ok(U.sniff(JPEG, "image/jpeg") && U.sniff(PNG, "image/png") && U.sniff(PDF, "application/pdf"));
  assert.ok(U.sniff(Buffer.from("GIF89a....."), "image/gif"));
  assert.ok(U.sniff(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 ")]), "image/webp"));
  assert.ok(!U.sniff(Buffer.from("<script>alert(1)</script>"), "image/jpeg"));
  assert.ok(!U.sniff(JPEG, "image/png"));
  assert.ok(!U.sniff(Buffer.alloc(2), "image/jpeg"));
  assert.ok(!U.sniff(JPEG, "text/html"));
});

test("safeName(): basename only, no path or control characters, 120 chars", () => {
  assert.strictEqual(U.safeName("../../etc/passwd"), "passwd");
  assert.strictEqual(U.safeName("a\u0000b<c>.jpg"), "a_b_c_.jpg");
  assert.strictEqual(U.safeName("x".repeat(300)).length, 120);
  assert.strictEqual(U.safeName(""), "file");
});

test("upload, list, download inline with nosniff, delete", async () => {
  const t = await setup();
  try {
    const r = await t.up("parent_id=1&filename=receipt%20one.jpg", "image/jpeg", JPEG);
    assert.strictEqual(r.status, 201);
    const { id } = await r.json();
    assert.deepStrictEqual(t.files.list(1).map((f) => [f.filename, f.mime, f.size]), [["receipt one.jpg", "image/jpeg", JPEG.length]]);
    const stored = fs.readdirSync(t.dir);
    assert.strictEqual(stored.length, 1);
    assert.match(stored[0], /^\d+-[0-9a-f]{16}\.jpg$/, "stored under a random name, not the user's");
    const g = await fetch(`${t.base}/api/files/${id}`);
    assert.strictEqual(g.status, 200);
    assert.strictEqual(g.headers.get("content-type"), "image/jpeg");
    assert.strictEqual(g.headers.get("x-content-type-options"), "nosniff");
    assert.strictEqual(g.headers.get("cache-control"), "private, no-cache");
    assert.match(g.headers.get("content-disposition"), /^inline; filename\*=UTF-8''receipt%20one\.jpg$/);
    assert.ok(Buffer.from(await g.arrayBuffer()).equals(JPEG));
    assert.strictEqual((await fetch(`${t.base}/api/files/${id}`, { method: "DELETE" })).status, 200);
    assert.strictEqual(fs.readdirSync(t.dir).length, 0);
    assert.strictEqual((await fetch(`${t.base}/api/files/${id}`)).status, 404);
  } finally { t.srv.close(); }
});

test("refuses: wrong type, lying type, empty, unknown parent, too big, too many", async () => {
  const t = await setup({ make: { maxBytes: 1000, maxPerParent: 2 } });
  try {
    assert.strictEqual((await t.up("parent_id=1", "text/html", Buffer.from("<script>"))).status, 415);
    assert.strictEqual((await t.up("parent_id=1&filename=a.jpg", "image/jpeg", Buffer.from("<script>alert(1)</script>"))).status, 415, "a script named .jpg");
    assert.strictEqual((await t.up("parent_id=1", "image/jpeg", Buffer.alloc(0))).status, 400);
    assert.strictEqual((await t.up("parent_id=99", "image/jpeg", JPEG)).status, 404);
    assert.strictEqual((await t.up("parent_id=abc", "image/jpeg", JPEG)).status, 404);
    assert.strictEqual((await t.up("parent_id=1", "image/jpeg", Buffer.concat([JPEG, Buffer.alloc(2000)]))).status, 413);
    assert.strictEqual((await t.up("parent_id=1", "application/pdf", PDF)).status, 201);
    assert.strictEqual((await t.up("parent_id=1", "image/png", PNG)).status, 201);
    assert.strictEqual((await t.up("parent_id=1", "image/jpeg", JPEG)).status, 400, "a third file for the same parent");
    assert.strictEqual((await t.up("parent_id=2", "image/jpeg", JPEG)).status, 201, "another parent is separate");
  } finally { t.srv.close(); }
});

test("removeFor() deletes a parent's files from disk; the guard can refuse everything", async () => {
  const t = await setup();
  try {
    await t.up("parent_id=1", "image/jpeg", JPEG);
    await t.up("parent_id=1", "image/png", PNG);
    await t.up("parent_id=2", "image/jpeg", JPEG);
    assert.strictEqual(fs.readdirSync(t.dir).length, 3);
    t.files.removeFor(1);
    assert.strictEqual(fs.readdirSync(t.dir).length, 1, "only parent 2's file is left on disk");
    t.db.prepare("DELETE FROM parent WHERE id=1").run();
    assert.strictEqual(t.files.list(1).length, 0, "rows cascade with the parent");
  } finally { t.srv.close(); }
  const g = await setup({ guard: () => { throw new U.HttpError("Only Alex and Sam.", 403); } });
  try {
    assert.strictEqual((await g.up("parent_id=1", "image/jpeg", JPEG)).status, 403);
    assert.strictEqual((await fetch(`${g.base}/api/files/1`)).status, 403);
  } finally { g.srv.close(); }
});

test("a stored_name can never climb out of the folder", async () => {
  const t = await setup();
  try {
    const outside = path.join(path.dirname(t.dir), "secret.txt");
    fs.writeFileSync(outside, "secret");
    t.db.prepare("INSERT INTO files (parent_id, filename, mime, size, stored_name) VALUES (1, 'x.jpg', 'image/jpeg', 6, '../secret.txt')").run();
    const r = await fetch(`${t.base}/api/files/1`);
    assert.notStrictEqual(await r.text(), "secret");
    t.files.removeFor(1);
    assert.ok(fs.existsSync(outside), "removeFor deleted a file outside the folder");
  } finally { t.srv.close(); }
});

// ---- BB-2 Photos everywhere (2026-12-03): photos-only, replace (cover photo), list route, sweep, viewer guard
test("BB-2: types IMAGES refuses a PDF; the list route answers; noun in the limit message", async () => {
  const t = await setup({ make: { types: U.IMAGES, maxPerParent: 1, noun: "photos" } });
  try {
    const pdf = await t.up("parent_id=1", "application/pdf", PDF);
    assert.strictEqual(pdf.status, 415);
    assert.match((await pdf.json()).error, /^Only photos \(JPEG, PNG, WebP, GIF\)\.$/);
    assert.strictEqual((await t.up("parent_id=1&filename=a.jpg", "image/jpeg", JPEG)).status, 201);
    const full = await t.up("parent_id=1", "image/png", PNG);
    assert.strictEqual(full.status, 400);
    assert.match((await full.json()).error, /1 photos/);
    const l = await fetch(`${t.base}/api/files?parent_id=1`);
    assert.strictEqual(l.status, 200);
    assert.deepStrictEqual((await l.json()).map((f) => f.filename), ["a.jpg"]);
    assert.strictEqual((await fetch(`${t.base}/api/files?parent_id=99`)).status, 404);
  } finally { t.srv.close(); }
});

test("BB-2: replace keeps the newest only (a cover photo) and removes the old file from disk", async () => {
  const t = await setup({ make: { types: U.IMAGES, maxPerParent: 1, replace: true } });
  try {
    assert.strictEqual((await t.up("parent_id=1&filename=old.jpg", "image/jpeg", JPEG)).status, 201);
    assert.strictEqual((await t.up("parent_id=1&filename=new.png", "image/png", PNG)).status, 201);
    assert.deepStrictEqual(t.files.list(1).map((f) => f.filename), ["new.png"]);
    assert.strictEqual(fs.readdirSync(t.dir).length, 1);
  } finally { t.srv.close(); }
});

test("BB-2: sweep() removes files no row points to, keeps trash-held and young files", async () => {
  const t = await setup();
  try {
    await t.up("parent_id=1", "image/jpeg", JPEG);
    await t.up("parent_id=2", "image/jpeg", JPEG);
    const [orphan] = t.db.prepare("SELECT stored_name FROM files WHERE parent_id=1").pluck().all();
    const [held] = t.db.prepare("SELECT stored_name FROM files WHERE parent_id=2").pluck().all();
    t.db.prepare("DELETE FROM files").run();   // e.g. the rows went with a cascade
    fs.writeFileSync(path.join(t.dir, "young.jpg"), "x");
    t.db.exec("CREATE TABLE row_trash (id INTEGER PRIMARY KEY, snapshot TEXT)");
    t.db.prepare("INSERT INTO row_trash (snapshot) VALUES (?)").run(JSON.stringify({ tree: { row: { stored_name: held } } }));
    const keep = U.namesInTrash(t.db);
    assert.ok(keep.has(held));
    assert.strictEqual(t.files.sweep({ keep }), 0, "everything is younger than 10 minutes");
    const hourAgo = new Date(Date.now() - 3600e3);
    for (const n of [orphan, held]) fs.utimesSync(path.join(t.dir, n), hourAgo, hourAgo);
    assert.strictEqual(t.files.sweep({ keep }), 1, "only the old orphan not held by the trash goes");
    const left = fs.readdirSync(t.dir);
    assert.ok(left.includes(held) && left.includes("young.jpg") && left.length === 2);
    assert.deepStrictEqual([...U.namesInTrash(new Database(":memory:"))], [], "no trash table = nothing held");
  } finally { t.srv.close(); }
});

test("BB-2: viewerGuard: household / adult levels; extended family and no email refused; POST refused before the body", async () => {
  const people = { find: (e) => ({ "alex@x": { adult: true }, "kid@x": { adult: false } })[String(e || "").toLowerCase()] || null };
  const hh = await setup({ guard: U.viewerGuard(people) });
  const ad = await setup({ guard: U.viewerGuard(people, { level: "adult" }) });
  const as = (email) => (email ? { "Cf-Access-Authenticated-User-Email": email } : {});
  const up = (t, email) => fetch(`${t.base}/api/files?parent_id=1`, { method: "POST", headers: { "Content-Type": "image/jpeg", ...as(email) }, body: JPEG });
  try {
    assert.strictEqual((await up(hh, "kid@x")).status, 201);
    assert.strictEqual((await up(hh, "brother@x")).status, 403, "extended family / unknown");
    assert.strictEqual((await up(hh, null)).status, 403, "no email");
    assert.strictEqual((await fetch(`${hh.base}/api/files?parent_id=1`, { headers: as("brother@x") })).status, 403);
    assert.strictEqual((await fetch(`${hh.base}/api/files/1`, { headers: as("brother@x") })).status, 403);
    assert.strictEqual((await fetch(`${hh.base}/api/files/1`, { method: "DELETE", headers: as("brother@x") })).status, 403);
    assert.strictEqual((await up(ad, "kid@x")).status, 403, "a kid on an adults-only app");
    assert.strictEqual((await up(ad, "ALEX@x")).status, 201);
  } finally { hh.srv.close(); ad.srv.close(); }
});
