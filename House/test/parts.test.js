const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "house-parts-"));
process.env.HOUSE_DATA_DIR = dataDir;
const { app } = require("../src/server");
const { db } = require("../src/db");
const pw = require("../src/paperwork");
const parts = require("../src/parts");

let base, srv;
test.before(async () => { srv = app.listen(0); await new Promise((r) => srv.once("listening", r)); base = `http://127.0.0.1:${srv.address().port}`; });
test.after(() => srv.close());
const call = async (url, { method = "GET", body, headers = {} } = {}) => {
  const r = await fetch(base + url, { method, headers: { "Content-Type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};
const token = () => fs.readFileSync(path.join(dataDir, "runner-token.txt"), "utf8").trim();
const RUN = () => ({ "X-Runner-Token": token() });
const addItem = (o) => Number(db.prepare("INSERT INTO items (name, brand, model, purchased_on, price, manual_url, warranty_until, room) VALUES (?,?,?,?,?,?,?,?)")
  .run(o.name, o.brand ?? null, o.model ?? null, o.purchased_on ?? null, o.price ?? null, o.manual_url ?? null, o.warranty_until ?? null, o.room ?? null).lastInsertRowid);
const noon = new Date("2026-12-02T18:00:00Z");
const reset = () => { for (const t of ["item_parts", "part_finds", "paperwork_finds", "paperwork_runs"]) db.prepare(`DELETE FROM ${t}`).run(); db.prepare("UPDATE items SET retired_on = '2020-01-01'").run(); };

test("clean: known kinds, plain text, no links or prices, at most 8, implausible filter sizes refused", () => {
  const c = parts.clean([
    { kind: "filter", name: "Furnace filter", spec: "20x25x1", note: "every 3 months" },
    { kind: "filter", name: "Furnace filter", spec: "20X25X1" },                            // duplicate (case)
    { kind: "bulb", name: "<b>Ceiling bulb</b>", spec: "E26 LED 9W" },
    { kind: "battery", name: "Remote", spec: "CR2032" },
    { kind: "repair", name: "Compressor", spec: "X1" },                                     // not a consumable kind
    { kind: "filter", name: "Weird filter", spec: "200x250x1" },                            // implausible size
    { kind: "filter", name: "Buy it", spec: "LT1000P", note: "https://shop.example/x" },    // shopping link
    { kind: "consumable", name: "x" },                                                      // name too short
    { kind: "filter", name: "Water filter", spec: "www.shop.com" },
    "junk", null,
  ]);
  assert.deepStrictEqual(c.map((p) => p.name), ["Furnace filter", "b Ceiling bulb /b", "Remote"]);
  assert.strictEqual(c[0].spec, "20x25x1");
  assert.strictEqual(parts.clean("nope").length, 0);
  const many = parts.clean(Array.from({ length: 20 }, (_, i) => ({ kind: "bulb", name: `Bulb number ${i}`, spec: "E26" })));
  assert.strictEqual(many.length, parts.MAX_PARTS);
  assert.strictEqual(parts.clean([{ kind: "filter", name: "A".repeat(500), spec: "S".repeat(500), note: "n".repeat(500) }])[0].name.length, 80);
});

test("filter sizes: plausible inches pass, nonsense fails, free text is left alone", () => {
  for (const ok of ["20x25x1", "16 x 25 x 4", "14 by 20 by 1", "LT1000P", "E26 LED 9W"]) assert.ok(parts.sizeOk(ok), ok);
  for (const bad of ["0x25x1", "20x25x99", "400x400"]) assert.ok(!parts.sizeOk(bad), bad);
});

test("claim: a thing with everything filled in is still asked for parts; re-check interval of 180 days is respected", () => {
  reset();
  const a = addItem({ name: "Furnace", brand: "Carrier", model: "59SC5", purchased_on: "2025-01-01", manual_url: "https://x.example/m.pdf", warranty_until: "2035-01-01", price: 5000 });
  const b = addItem({ name: "Fridge", brand: "LG", model: "LRYKC", price: 3000 });
  addItem({ name: "No model", brand: "GE" });
  const run = pw.claim(db, noon);
  assert.ok(run.run_id);
  assert.deepStrictEqual(run.items.map((i) => i.id).sort(), [a, b].sort());
  assert.ok(run.items.every((i) => i.want_parts === true), "both want parts");
  assert.strictEqual(run.items.find((i) => i.id === a).has_manual, 1, "paperwork flags still there");
  const stored = db.prepare("SELECT parts_ids FROM paperwork_runs WHERE id = ?").get(run.run_id).parts_ids;
  assert.deepStrictEqual(JSON.parse(stored).sort(), [a, b].sort());
  pw.finish(db, run.run_id, { results: [{ id: a, parts: [] }, { id: b, parts: [{ kind: "filter", name: "Water filter", spec: "LT1000P" }] }] });
  // the parts interval: neither is asked again at once (a has a "none" find, b a pending one)
  // the first run happened at the test's fixed noon (was "real now - 30 hours", which landed on the same Chicago
  // day as noon + 1 day whenever the real clock was Dec 4 06:00 - Dec 5 06:00, and failed the 2026-12-05 nightly)
  db.prepare("UPDATE paperwork_runs SET started_at = ?").run(noon.toISOString().slice(0, 19).replace("T", " "));
  assert.strictEqual(pw.claim(db, new Date(noon.getTime() + 86400000)).run_id, null, "nothing eligible inside 180 days (b still needs paperwork? it was looked up under 60 days ago)");
  db.prepare("UPDATE part_finds SET found_at = datetime('now', '-181 days')").run();
  db.prepare("UPDATE paperwork_finds SET found_at = datetime('now', '-61 days')").run();
  const again = pw.claim(db, new Date(noon.getTime() + 86400000));
  assert.ok(again.run_id, "after 180 days it is asked again");
  assert.ok(again.items.some((i) => i.id === a));
  pw.finish(db, again.run_id, { error: "x" });
});

test("a thing only asked for parts gets no paperwork row; a thing asked for neither is not recorded as parts", () => {
  reset();
  const a = addItem({ name: "Furnace", brand: "Carrier", model: "59SC5", purchased_on: "2025-01-01", manual_url: "https://x.example/m.pdf", warranty_until: "2035-01-01" });
  const run = pw.claim(db, noon);
  const r = pw.finish(db, run.run_id, { results: [{ id: a, manual_url: "https://x.example/other.pdf", parts: [{ kind: "filter", name: "Furnace filter", spec: "16x25x1" }] }] });
  assert.strictEqual(r.parts, 1);
  assert.strictEqual(db.prepare("SELECT COUNT(*) FROM paperwork_finds WHERE item_id = ?").pluck().get(a), 0);
  assert.strictEqual(db.prepare("SELECT COUNT(*) FROM part_finds WHERE item_id = ? AND state = 'pending'").pluck().get(a), 1);
});

test("suggestion -> Add puts parts on the thing and in the store list; Undo removes exactly those; Dismiss and Restore", async () => {
  reset();
  const a = addItem({ name: "Furnace", brand: "Carrier", model: "59SC5", price: 5000, room: "Garage" });
  const run = pw.claim(db, noon);
  pw.finish(db, run.run_id, { results: [{ id: a, source_url: "https://carrier.example/manual", parts: [
    { kind: "filter", name: "Furnace filter", spec: "20x25x1", note: "every 3 months" }, { kind: "bulb", name: "Pilot light", spec: "E12" }] }] });
  const list = (await call("/api/part-finds")).body.pending;
  assert.strictEqual(list.length, 1);
  assert.strictEqual(list[0].item_name, "Furnace");
  assert.strictEqual(list[0].parts.length, 2);
  assert.deepStrictEqual((await call("/api/parts")).body.parts, [], "nothing on the store list before Add");
  assert.strictEqual((await call(`/api/part-finds/${list[0].id}/apply`, { method: "POST", body: {} })).status, 200);
  assert.strictEqual((await call(`/api/part-finds/${list[0].id}/apply`, { method: "POST", body: {} })).status, 409, "not twice");
  const store = (await call("/api/parts")).body.parts;
  assert.deepStrictEqual(store.map((p) => [p.item_name, p.room, p.kind, p.spec]), [["Furnace", "Garage", "bulb", "E12"], ["Furnace", "Garage", "filter", "20x25x1"]]);
  const item = (await call(`/api/items/${a}`)).body;
  assert.strictEqual(item.parts.length, 2);
  assert.strictEqual((await call("/api/part-finds")).body.pending.length, 0);
  // remove one by hand, then Undo only takes away what is left of that find
  assert.strictEqual((await call(`/api/parts/${item.parts[0].id}`, { method: "DELETE" })).status, 200);
  assert.strictEqual((await call(`/api/parts/${item.parts[0].id}`, { method: "DELETE" })).status, 404);
  assert.strictEqual((await call(`/api/part-finds/${list[0].id}/undo`, { method: "POST", body: {} })).status, 200);
  assert.strictEqual(db.prepare("SELECT COUNT(*) FROM item_parts").pluck().get(), 0);
  assert.strictEqual((await call("/api/part-finds")).body.pending.length, 1, "back to pending");
  assert.strictEqual((await call(`/api/part-finds/${list[0].id}/dismiss`, { method: "POST", body: {} })).status, 200);
  assert.strictEqual((await call("/api/part-finds")).body.pending.length, 0);
  assert.strictEqual((await call(`/api/part-finds/${list[0].id}/restore`, { method: "POST", body: {} })).status, 200);
  assert.strictEqual((await call("/api/part-finds")).body.pending.length, 1);
});

test("a retired thing's parts leave the store list; deleting a thing takes its parts with it; a foreign Origin is refused", async () => {
  reset();
  const a = addItem({ name: "Old vac", brand: "Dyson", model: "V8", price: 300 });
  db.prepare("INSERT INTO item_parts (item_id, kind, name, spec) VALUES (?, 'filter', 'Vac filter', 'DY-1')").run(a);
  assert.strictEqual((await call("/api/parts")).body.parts.length, 1);
  db.prepare("UPDATE items SET retired_on = '2026-12-01' WHERE id = ?").run(a);
  assert.strictEqual((await call("/api/parts")).body.parts.length, 0);
  const id = db.prepare("SELECT id FROM item_parts").pluck().get();
  const evil = await fetch(`${base}/api/parts/${id}`, { method: "DELETE", headers: { Origin: "https://evil.example" } });
  assert.strictEqual(evil.status, 403);
  assert.strictEqual((await fetch(`${base}/api/items/${a}`, { method: "DELETE" })).status, 200);
  assert.strictEqual(db.prepare("SELECT COUNT(*) FROM item_parts").pluck().get(), 0);
});

test("results over the runner's door are cleaned (HTML, links, sizes) before they are stored", async () => {
  reset();
  const a = addItem({ name: "Oven", brand: "GE", model: "JB735", price: 1200 });
  const run = pw.claim(db, noon);
  const done = await call(`/api/runner/paperwork/${run.run_id}`, { method: "POST", headers: RUN(), body: { results: [{ id: a, parts: [
    { kind: "bulb", name: "Oven lamp <script>", spec: "E17 40W" }, { kind: "filter", name: "Vent filter", spec: "999x999", note: "x" }, { kind: "consumable", name: "Buy at https://shop.example" }] }] } });
  assert.strictEqual(done.status, 200);
  assert.strictEqual(done.body.parts, 1);
  const f = (await call("/api/part-finds")).body.pending[0];
  assert.deepStrictEqual(f.parts.map((p) => p.name), ["Oven lamp script"]);
});
