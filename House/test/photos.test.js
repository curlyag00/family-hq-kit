// BB-2 Photos everywhere (2026-12-03): photos on a task's "Done with details" entry. Household only; 10 per entry.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "house-photos-"));
process.env.HOUSE_DATA_DIR = tmp;
process.env.PEOPLE_FILE = path.join(tmp, "people.json");
fs.writeFileSync(process.env.PEOPLE_FILE, JSON.stringify({ people: [{ email: "alex@test.example", name: "Alex", level: "private" }, { email: "kid@test.example", name: "Kid", level: "kid" }], extended: [{ email: "bro@test.example", name: "Bro" }] }));
const { app, sweepTaskPhotos } = require("../src/server");
const { db } = require("../src/db");

const AS = (email) => (email ? { "Cf-Access-Authenticated-User-Email": email } : {});
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100, 1)]);
const DIR = path.join(tmp, "task-photos");
let base, srv;
test.before(async () => {
  srv = app.listen(0);
  await new Promise((r) => srv.once("listening", r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
test.after(() => srv.close());
const j = async (url, opts = {}) => { const r = await fetch(base + url, { ...opts, headers: { "Content-Type": "application/json", ...(opts.headers || {}) } }); return { status: r.status, body: await r.json().catch(() => null) }; };
const up = (cid, type = "image/jpeg", body = JPEG, email = "kid@test.example") => fetch(`${base}/api/completion-photos?completion_id=${cid}&filename=filter.jpg`, { method: "POST", headers: { "Content-Type": type, ...AS(email) }, body });
async function newTask(title) { return (await j("/api/tasks", { method: "POST", body: JSON.stringify({ title, every_n: 3, every_unit: "month" }) })).body.id; }
async function done(tid) { return (await j(`/api/tasks/${tid}/done`, { method: "POST", body: JSON.stringify({ notes: "20x25x1" }) })).body.id; }

test("BB-2: a photo on a done entry: upload (a kid may), shown in the history, view, delete", async () => {
  const tid = await newTask("Change HVAC filter");
  const cid = await done(tid);
  const r = await up(cid);
  assert.strictEqual(r.status, 201);
  const { id } = await r.json();
  const h = (await j(`/api/tasks/${tid}/history`)).body;
  assert.deepStrictEqual(h[0].photos.map((p) => p.filename), ["filter.jpg"]);
  const g = await fetch(`${base}/api/completion-photos/${id}`, { headers: AS("alex@test.example") });
  assert.strictEqual(g.status, 200);
  assert.strictEqual(g.headers.get("x-content-type-options"), "nosniff");
  assert.strictEqual((await fetch(`${base}/api/completion-photos/${id}`, { method: "DELETE", headers: AS("alex@test.example") })).status, 200);
  assert.strictEqual((await j(`/api/tasks/${tid}/history`)).body[0].photos.length, 0);
});

test("BB-2: 10 per entry; wrong type and oversize refused; unknown entry 404", async () => {
  const cid = await done(await newTask("Clean gutters"));
  assert.strictEqual((await up(cid, "application/pdf", Buffer.from("%PDF-1.4 x"))).status, 415);
  assert.strictEqual((await up(cid, "image/png", JPEG)).status, 415, "bytes must match the type");
  assert.strictEqual((await up(cid, "image/jpeg", Buffer.concat([JPEG, Buffer.alloc(8 * 1024 * 1024)]))).status, 413);
  assert.strictEqual((await up(99999)).status, 404);
  for (let i = 0; i < 10; i++) assert.strictEqual((await up(cid)).status, 201);
  const over = await up(cid);
  assert.strictEqual(over.status, 400);
  assert.match((await over.json()).error, /10 photos/);
});

test("BB-2: the extended family and a request with no Access email get 403 on every photo route", async () => {
  const cid = await done(await newTask("Flush water heater"));
  const id = (await (await up(cid)).json()).id;
  for (const who of ["bro@test.example", "someone@else.example", null]) {
    assert.strictEqual((await up(cid, "image/jpeg", JPEG, who)).status, 403, `${who} upload`);
    assert.strictEqual((await fetch(`${base}/api/completion-photos?completion_id=${cid}`, { headers: AS(who) })).status, 403, `${who} list`);
    assert.strictEqual((await fetch(`${base}/api/completion-photos/${id}`, { headers: AS(who) })).status, 403, `${who} view`);
    assert.strictEqual((await fetch(`${base}/api/completion-photos/${id}`, { method: "DELETE", headers: AS(who) })).status, 403, `${who} delete`);
  }
});

test("BB-2: removing a done entry removes its photos from the disk", async () => {
  const cid = await done(await newTask("Test smoke alarms"));
  await up(cid); await up(cid);
  const stored = db.prepare("SELECT stored_name FROM completion_photos WHERE completion_id=?").pluck().all(cid);
  assert.strictEqual((await j(`/api/completions/${cid}`, { method: "DELETE" })).status, 200);
  for (const n of stored) assert.ok(!fs.existsSync(path.join(DIR, n)));
});

test("BB-2: a soft-deleted task keeps its photos for Restore; after the purge the sweep removes them", async () => {
  const tid = await newTask("Seal grout");
  const cid = await done(tid);
  await up(cid);
  const [name] = db.prepare("SELECT stored_name FROM completion_photos WHERE completion_id=?").pluck().all(cid);
  const old = new Date(Date.now() - 3600e3);
  fs.utimesSync(path.join(DIR, name), old, old);   // older than the sweep's 10-minute grace
  const del = (await j(`/api/tasks/${tid}`, { method: "DELETE" })).body;
  assert.ok(del.trash);
  assert.strictEqual(db.prepare("SELECT COUNT(*) FROM completion_photos WHERE completion_id=?").pluck().get(cid), 0, "rows went with the cascade");
  sweepTaskPhotos();
  assert.ok(fs.existsSync(path.join(DIR, name)), "held by the Recently deleted snapshot");
  assert.strictEqual((await j(`/api/trash/${del.trash}/restore`, { method: "POST", body: "{}" })).status, 200);
  const h = (await j(`/api/tasks/${tid}/history`)).body;
  assert.strictEqual(h[0].photos.length, 1, "Restore brings the photo back");
  assert.strictEqual((await fetch(`${base}/api/completion-photos/${h[0].photos[0].id}`, { headers: AS("alex@test.example") })).status, 200);
  // delete again, then pretend 30 days passed: purge drops the snapshot and the sweep the file
  const del2 = (await j(`/api/tasks/${tid}`, { method: "DELETE" })).body;
  db.prepare("UPDATE row_trash SET deleted_at = ? WHERE id = ?").run(new Date(Date.now() - 31 * 864e5).toISOString(), del2.trash);
  require("../src/trash").purge(db, { trashDir: path.join(tmp, "files-trash") });
  sweepTaskPhotos();
  assert.ok(!fs.existsSync(path.join(DIR, name)), "gone after the purge");
});

test("BB-2: the page loads the shared photo picker; the worker shell lists it", async () => {
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /<script src="_shared\/upload\.js"><\/script>\s*<script src="_shared\/photos\.js"><\/script>/);
  const js = await (await fetch(`${base}/app.js`)).text();
  assert.match(js, /familyPhotos\.picker\(/);
  assert.match(await (await fetch(`${base}/sw.js`)).text(), /_shared\/photos\.js/);
});
