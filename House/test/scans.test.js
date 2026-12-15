// The house in 3D, step 1 (2026-12-14): room scans stored on the pool by room and year, checked by their first bytes and capped,
// adults only (same origin), the plan with each room's years, pins (Binder pins hidden from kids), the 20 cm card's scale and
// measuring, the scan week, the yearly To-do repeat, the printable card, the viewer's vendor files, and the plan geometry passthrough.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const zlib = require("zlib");

process.env.HOUSE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "house-scans-"));
const SCANS = fs.mkdtempSync(path.join(os.tmpdir(), "house-scans-pool-"));
process.env.HOUSE_SCANS_DIR = SCANS;
process.env.HOUSE_SCAN_MAX_MB = "1";
const R = require("../public/scans-rules");
const card = require("../tools/scale-card");

const planRooms = [
  { name: "Kitchen", floor: "down", x: 10, y: 10, w: 20, h: 15 },
  { name: "Den", floor: "down", x: 30, y: 10, w: 15, h: 15 },
  { name: "Primary Bedroom", floor: "up", x: 0, y: 0, w: 20, h: 20 },
  { name: "Closet", floor: "up" },
];
const smart = http.createServer((req, res) => {
  if (req.url !== "/api/rooms") { res.writeHead(404); return res.end("{}"); }
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ grid: { w: 40, h: 30 }, rooms: planRooms }));
});

const ALEX = { "Cf-Access-Authenticated-User-Email": "alex@example.com" };
const SAM = { "Cf-Access-Authenticated-User-Email": "sam@example.com" };
const KID = { "Cf-Access-Authenticated-User-Email": "zoe@example.com" };
const spz = (extra = 0) => zlib.gzipSync(Buffer.concat([Buffer.from("NGSP"), Buffer.from([2, 0, 0, 0]), Buffer.alloc(64 + extra, 7)]));
const ply = () => Buffer.from("ply\nformat binary_little_endian 1.0\nelement vertex 1\nend_header\n\0\0\0\0");

let base, srv, house, db;
test.before(async () => {
  smart.listen(0, "127.0.0.1"); await new Promise((r) => smart.once("listening", r));
  process.env.SMARTHOME_URL = `http://127.0.0.1:${smart.address().port}`;
  house = require("../src/server");
  db = require("../src/db").db;
  srv = house.app.listen(0, "127.0.0.1"); await new Promise((r) => srv.once("listening", r));
  base = `http://127.0.0.1:${srv.address().port}`;
  assert.strictEqual(await house.planRooms.refresh(), true);
});
test.after(() => { srv.close(); smart.close(); });

const call = async (url, { method = "GET", body, headers = {} } = {}) => {
  const r = await fetch(base + url, { method, headers: { "Content-Type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
};
const upload = async (qs, buf, headers = ALEX) => {
  const r = await fetch(`${base}/api/scans?${qs}`, { method: "POST", headers: { "Content-Type": "application/octet-stream", ...headers }, body: buf });
  return { status: r.status, body: await r.json() };
};

test("uploads: an .spz and a .ply are stored on the pool as <room>/<year>/<id>-<hash>.<ext>, named by the plan's spelling", async () => {
  const a = await upload("room=kitchen&year=2025&filename=kitchen.spz", spz());
  assert.strictEqual(a.status, 201, JSON.stringify(a.body));
  assert.strictEqual(a.body.room, "Kitchen");
  assert.strictEqual(a.body.format, "spz");
  assert.strictEqual(a.body.uploaded_by, "alex");
  const s = db.prepare("SELECT * FROM scans WHERE id = ?").get(a.body.id);
  assert.match(s.stored, new RegExp(`^kitchen/2025/${a.body.id}-[0-9a-f]{8}\\.spz$`));
  assert.ok(fs.existsSync(path.join(SCANS, ...s.stored.split("/"))));
  assert.strictEqual(s.sha256.length, 64);

  const b = await upload("room=Kitchen&year=2026", ply(), SAM);
  assert.strictEqual(b.status, 201);
  assert.strictEqual(b.body.format, "ply");

  const f = await fetch(`${base}/api/scans/${a.body.id}/file`, { headers: KID });
  assert.strictEqual(f.status, 200, "everyone in the family can look");
  assert.deepStrictEqual(Buffer.from(await f.arrayBuffer()), spz());
  assert.strictEqual(f.headers.get("etag"), `"${s.sha256}"`);
  assert.ok(!fs.readdirSync(path.join(SCANS, "kitchen", "2025")).some((n) => n.startsWith(".upload-")), "no temp file left");
});

test("uploads refused: not a splat (415), gzip that isn't SPZ (415), over the cap (413), a kid, another site, a room off the plan, a bad year", async () => {
  assert.strictEqual((await upload("room=Den&year=2025", Buffer.from("not a scan at all"))).status, 415);
  assert.strictEqual((await upload("room=Den&year=2025", zlib.gzipSync(Buffer.from("hello world, not splats")))).status, 415);
  const big = await upload("room=Den&year=2025", Buffer.concat([Buffer.from("ply\n"), Buffer.alloc(1024 * 1024 + 10)]));
  assert.strictEqual(big.status, 413);
  assert.match(big.body.error, /1 MB/);
  assert.strictEqual((await upload("room=Den&year=2025", ply(), KID)).status, 403);
  assert.strictEqual((await upload("room=Den&year=2025", ply(), { ...ALEX, Origin: "https://evil.example" })).status, 403);
  assert.strictEqual((await upload("room=Garage&year=2025", ply())).status, 400);
  assert.strictEqual((await upload("room=Den&year=2019", ply())).status, 400);
  assert.strictEqual((await upload(`room=Den&year=${Number(new Date().getFullYear()) + 2}`, ply())).status, 400);
  assert.strictEqual(db.prepare("SELECT COUNT(*) FROM scans WHERE room = 'Den'").pluck().get(), 0, "nothing stored");
  assert.ok(!fs.existsSync(path.join(SCANS, "den", "2025")) || !fs.readdirSync(path.join(SCANS, "den", "2025")).length, "no partial files");
});

test("the overview: floors from the plan's rectangles, each room's years (newest upload per year), unplaced rooms, who may edit", async () => {
  const again = await upload("room=Kitchen&year=2025", spz(5));
  assert.strictEqual(again.status, 201);
  const o = (await call("/api/scans", { headers: KID })).body;
  assert.strictEqual(o.drawn, true);
  assert.strictEqual(o.can_edit, false);
  assert.strictEqual(o.max_mb, 1);
  const down = o.floors.find((f) => f.key === "down");
  assert.deepStrictEqual([down.w, down.h], [35, 15], "the floor's box is the rooms' bounds");
  const kitchen = down.rooms.find((r) => r.name === "Kitchen");
  assert.deepStrictEqual([kitchen.x, kitchen.y], [0, 0]);
  assert.deepStrictEqual(kitchen.years.map((y) => y.year), [2025, 2026]);
  assert.strictEqual(kitchen.years[0].scan_id, again.body.id, "the newer 2025 upload wins the slider");
  assert.deepStrictEqual(o.floors.find((f) => f.key === "up").unplaced, ["Closet"]);
  assert.ok(o.scan_week && typeof o.scan_week.days_until === "number");
  assert.strictEqual((await call("/api/scans", { headers: SAM })).body.can_edit, true);
});

test("pins: link a House thing or a Binder entry; kids don't see Binder pins; a missing thing is refused; adults only", async () => {
  const id = db.prepare("SELECT id FROM scans WHERE room = 'Kitchen' AND deleted_at IS NULL ORDER BY id LIMIT 1").pluck().get();
  const item = Number(db.prepare("INSERT INTO items (name, room) VALUES ('Water shut-off', 'Kitchen')").run().lastInsertRowid);
  const p1 = await call(`/api/scans/${id}/pins`, { method: "POST", headers: ALEX, body: { pos: [1, 2, 3], label: "  Water <b>shut-off</b> ", link: { kind: "item", id: item } } });
  assert.strictEqual(p1.status, 201);
  const p2 = await call(`/api/scans/${id}/pins`, { method: "POST", headers: SAM, body: { pos: [0, 0, 1], label: "Warranty", link: { kind: "binder", id: 42 } } });
  assert.strictEqual(p2.status, 201);
  assert.strictEqual((await call(`/api/scans/${id}/pins`, { method: "POST", headers: ALEX, body: { pos: [0, 0, 0], label: "Ghost", link: { kind: "item", id: 999999 } } })).status, 400);
  assert.strictEqual((await call(`/api/scans/${id}/pins`, { method: "POST", headers: ALEX, body: { pos: [0, 0], label: "x", link: { kind: "item", id: item } } })).status, 400);
  assert.strictEqual((await call(`/api/scans/${id}/pins`, { method: "POST", headers: KID, body: { pos: [0, 0, 0], label: "x", link: { kind: "item", id: item } } })).status, 403);

  const adult = (await call(`/api/scans/${id}`, { headers: ALEX })).body;
  assert.deepStrictEqual(adult.pins.map((p) => [p.label, p.link]), [["Water b shut-off /b", `./#things/${item}`], ["Warranty", "../binder/#e-42"]]);
  const kid = (await call(`/api/scans/${id}`, { headers: KID })).body;
  assert.deepStrictEqual(kid.pins.map((p) => p.kind), ["item"]);
  assert.strictEqual(kid.can_edit, false);

  assert.strictEqual((await call(`/api/scan-pins/${p2.body.id}`, { method: "DELETE", headers: KID })).status, 403);
  assert.strictEqual((await call(`/api/scan-pins/${p2.body.id}`, { method: "DELETE", headers: ALEX })).status, 200);
});

test("scale: the card's two taps set metres per unit; measuring then gives real sizes; clear removes it", async () => {
  const id = db.prepare("SELECT id FROM scans WHERE room = 'Kitchen' AND deleted_at IS NULL ORDER BY id LIMIT 1").pluck().get();
  assert.strictEqual((await call(`/api/scans/${id}/scale`, { method: "PUT", headers: ALEX, body: { a: [0, 0, 0], b: [0, 0, 0] } })).status, 400);
  const r = await call(`/api/scans/${id}/scale`, { method: "PUT", headers: ALEX, body: { a: [0, 0, 0], b: [0.5, 0, 0] } });
  assert.strictEqual(r.status, 200);
  assert.ok(Math.abs(r.body.scale_m - 0.4) < 1e-9);
  assert.deepStrictEqual(r.body.scale_b, [0.5, 0, 0]);
  const m = R.measure([0, 0, 0], [0, 7.62, 0], r.body.scale_m);   // 7.62 units * 0.4 = 3.048 m = 10 ft
  assert.strictEqual(m.text, "10 ft 0 in (3.05 m)");
  assert.strictEqual(R.measure([0, 0, 0], [0.5, 0, 0], 0.4).text, "8 in (20 cm)");
  assert.throws(() => R.measure([0, 0, 0], [1, 0, 0], null), /scale card/);
  assert.strictEqual((await call(`/api/scans/${id}/scale`, { method: "PUT", headers: KID, body: { clear: true } })).status, 403);
  assert.strictEqual((await call(`/api/scans/${id}/scale`, { method: "PUT", headers: ALEX, body: { clear: true } })).body.scale_m, null);
});

test("delete: hidden at once, the file moved to _deleted for Alex to clear, gone from the slider", async () => {
  const s = db.prepare("SELECT * FROM scans WHERE room = 'Kitchen' AND year = 2026 AND deleted_at IS NULL").get();
  assert.strictEqual((await call(`/api/scans/${s.id}`, { method: "DELETE", headers: KID })).status, 403);
  assert.strictEqual((await call(`/api/scans/${s.id}`, { method: "DELETE", headers: ALEX })).status, 200);
  assert.strictEqual((await call(`/api/scans/${s.id}`)).status, 404);
  assert.ok(fs.existsSync(path.join(SCANS, "_deleted", path.basename(s.stored))));
  const o = (await call("/api/scans", { headers: ALEX })).body;
  assert.deepStrictEqual(o.floors.find((f) => f.key === "down").rooms.find((r) => r.name === "Kitchen").years.map((y) => y.year), [2025]);
});

test("scan rules: the scan week, the default year, the year slider, file kinds, labels", () => {
  assert.deepStrictEqual(R.scanWeek("2026-12-14"), { active: false, year: 2026, from: "2026-12-25", to: "2026-12-31", days_until: 11 });
  assert.strictEqual(R.scanWeek("2026-12-25").active, true);
  assert.strictEqual(R.scanWeek("2026-12-31").days_until, 0);
  assert.strictEqual(R.scanWeek("2027-01-01").days_until, 358);
  assert.strictEqual(R.defaultYear("2027-01-07"), 2026);
  assert.strictEqual(R.defaultYear("2027-01-08"), 2027);
  assert.strictEqual(R.defaultYear("2026-12-28"), 2026);
  assert.deepStrictEqual(R.yearsFor([{ id: 1, room: "Den", year: 2025, uploaded_at: "a" }, { id: 2, room: "den ", year: 2025, uploaded_at: "b" }, { id: 3, room: "Den", year: 2024, uploaded_at: "c" }, { id: 4, room: "Kitchen", year: 2023, uploaded_at: "d" }], "DEN"),
    [{ year: 2024, scan_id: 3 }, { year: 2025, scan_id: 2 }]);
  assert.strictEqual(R.kindOf(Buffer.from("ply\r\n")), "ply");
  assert.strictEqual(R.kindOf(Buffer.from("PLY\n")), null);
  assert.strictEqual(R.cleanLabel("x".repeat(80)).length, 60);
  assert.deepStrictEqual(R.planFloors([{ name: "A", floor: "down" }]), [{ key: "down", label: "Downstairs", w: 0, h: 0, rooms: [], unplaced: ["A"] }]);
});

test("the scan-week reminder: To-do takes the yearly Dec 25 repeat the 3D page sends", () => {
  const repeat = require("../../Todo/src/repeat");
  assert.deepStrictEqual(repeat.normalize({ type: "yearly", month: 12, day: 25 }), { type: "yearly", month: 12, day: 25 });
  const js = fs.readFileSync(path.join(__dirname, "..", "public", "3d.js"), "utf8");
  assert.match(js, /repeat:\s*\{\s*type:\s*"yearly",\s*month:\s*12,\s*day:\s*25\s*\}/);
});

test("the printable 20 cm card: 220 x 40 x 2.8 mm, bar middles 200 mm apart, the STL in public matches the tool", () => {
  assert.strictEqual(card.CENTRES[1] - card.CENTRES[0], 200);
  const f = card.facets();
  assert.strictEqual(f.length, 36);
  const vs = f.flatMap((t) => t.v);
  const span = (i) => [Math.min(...vs.map((v) => v[i])), Math.max(...vs.map((v) => v[i]))];
  assert.deepStrictEqual(span(0), [0, 220]);
  assert.deepStrictEqual(span(1), [0, 40]);
  assert.ok(Math.abs(span(2)[1] - 2.8) < 1e-9 && span(2)[0] === 0);
  assert.strictEqual(fs.readFileSync(path.join(__dirname, "..", "public", "scale-card.stl"), "utf8"), card.stl(), "rerun: node tools/scale-card.js");
});

test("the viewer's files are served from node_modules (Spark and three), nothing else", async () => {
  for (const f of ["spark.module.min.js", "three.module.js", "three.core.js"]) {
    const r = await fetch(`${base}/vendor/${f}`);
    assert.strictEqual(r.status, 200, f);
    assert.ok((await r.text()).length > 1000);
  }
  assert.strictEqual((await fetch(`${base}/vendor/..%2Fpackage.json`)).status, 404);
  assert.strictEqual((await fetch(`${base}/vendor/express.js`)).status, 404);
});

test("family-core planrooms passes Smart Home's rectangles through, whole cells only", () => {
  const plan = require("../../family-core/planrooms");
  const l = house.planRooms.list();
  assert.deepStrictEqual(l.rooms.find((r) => r.name === "Kitchen"), { name: "Kitchen", floor: "down", floor_label: "Downstairs", outdoor: false, x: 10, y: 10, w: 20, h: 15 });
  assert.ok(!("x" in l.rooms.find((r) => r.name === "Closet")));
  assert.strictEqual(typeof plan.make, "function");
});
