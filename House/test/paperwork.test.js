const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "house-pw-"));
process.env.HOUSE_DATA_DIR = dataDir;
const { app } = require("../src/server");
const { db } = require("../src/db");
const pw = require("../src/paperwork");

let base, srv;
test.before(async () => { srv = app.listen(0); await new Promise((r) => srv.once("listening", r)); base = `http://127.0.0.1:${srv.address().port}`; });
test.after(() => srv.close());
const ALEX = { "Cf-Access-Authenticated-User-Email": "alex@example.com" };
const call = async (url, { method = "GET", body, headers = {} } = {}) => {
  const r = await fetch(base + url, { method, headers: { "Content-Type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};
const token = () => fs.readFileSync(path.join(dataDir, "runner-token.txt"), "utf8").trim();
const RUN = () => ({ "X-Runner-Token": token() });
const addItem = (o) => Number(db.prepare("INSERT INTO items (name, brand, model, purchased_on, price, manual_url, warranty_until) VALUES (?,?,?,?,?,?,?)").run(o.name, o.brand ?? null, o.model ?? null, o.purchased_on ?? null, o.price ?? null, o.manual_url ?? null, o.warranty_until ?? null).lastInsertRowid);
const noon = new Date("2026-10-25T12:00:00Z");

test("clean: https links and whole months only; nothing usable = null", () => {
  assert.deepStrictEqual(pw.clean({ manual_url: "https://www.lg.com/manual.pdf", warranty_months: 12, source_url: "https://www.lg.com/support", note: "<b>1 year</b>" }),
    { manual_url: "https://www.lg.com/manual.pdf", warranty_months: 12, source_url: "https://www.lg.com/support", note: "b 1 year /b" });
  assert.strictEqual(pw.clean({ manual_url: "javascript:alert(1)", warranty_months: 0 }), null);
  assert.strictEqual(pw.clean({ manual_url: "http://insecure.example/m.pdf" }), null);
  assert.strictEqual(pw.clean({ warranty_months: 1.5 }), null);
  assert.strictEqual(pw.clean({ warranty_months: 999 }), null);
  assert.deepStrictEqual(pw.clean({ warranty_months: 24, manual_url: "https://x.example/has space" }).manual_url, null);
});

test("who is looked up: brand and model, something still missing, not retired, not looked up in the last 60 days", () => {
  const ok = addItem({ name: "Oven", brand: "GE", model: "JB735", purchased_on: "2025-03-01", price: 1200 });
  addItem({ name: "No model", brand: "GE" });
  addItem({ name: "Has both", brand: "LG", model: "X", purchased_on: "2025-01-01", manual_url: "https://x.example/m.pdf", warranty_until: "2026-01-01" });
  addItem({ name: "Manual but no purchase date", brand: "LG", model: "Y", manual_url: "https://x.example/m.pdf" });
  const old = addItem({ name: "Retired", brand: "A", model: "B" });
  db.prepare("UPDATE items SET retired_on = '2025-01-01' WHERE id = ?").run(old);
  const ids = pw.eligible(db, 100).map((i) => i.id);
  assert.ok(ids.includes(ok));
  assert.ok(!pw.eligible(db, 100).some((i) => ["No model", "Has both", "Manual but no purchase date", "Retired"].includes(i.name)));
});

test("the runner's door needs the token; claim is once a day after 03:00 Central; a request goes first", async () => {
  assert.strictEqual((await call("/api/runner/paperwork/claim", { method: "POST" })).status, 403);
  assert.strictEqual((await call("/api/runner/paperwork/claim", { method: "POST", headers: { "X-Runner-Token": "nope" } })).status, 403);
  const early = pw.claim(db, new Date("2026-10-25T07:00:00Z")); // 02:00 Central
  assert.strictEqual(early.run_id, null);
  // one automatic run per Chicago day: a run at 03:10 does not allow another at 23:10 the same day, but does the next morning
  const t0 = new Date("2026-10-25T08:10:00Z"); // 03:10 Central
  const run1 = pw.claim(db, t0);
  assert.ok(run1.run_id);
  pw.finish(db, run1.run_id, { error: "x" });
  db.prepare("UPDATE paperwork_runs SET started_at = '2026-10-25 08:10:00' WHERE id = ?").run(run1.run_id);
  assert.strictEqual(pw.claim(db, new Date("2026-10-26T04:10:00Z")).run_id, null, "23:10 the same Chicago day");
  const next = pw.claim(db, new Date("2026-10-26T08:10:00Z"));
  assert.ok(next.run_id, "03:10 the next day");
  pw.finish(db, next.run_id, { error: "x" });
  db.prepare("DELETE FROM paperwork_runs").run();
  const first = pw.claim(db, noon);
  assert.ok(first.run_id && first.items.length >= 1 && first.items.length <= 5);
  assert.strictEqual(pw.claim(db, noon).run_id, null, "busy");
  db.prepare("UPDATE paperwork_runs SET status = 'done', started_at = datetime('now', '-30 hours') WHERE id = ?").run(first.run_id);
  db.prepare("DELETE FROM paperwork_finds").run();
  const asked = await call("/api/finds/request", { method: "POST", headers: ALEX });
  assert.strictEqual(asked.status, 200);
  assert.strictEqual((await call("/api/finds/request", { method: "POST", headers: ALEX })).body.already, true, "one waiting request at a time");
  const second = pw.claim(db, new Date("2026-10-25T08:00:00Z")); // early, but asked for
  assert.ok(second.run_id, "a request runs at once");
  pw.finish(db, second.run_id, { error: "x" });
});

test("only Alex and Sam can start a look-up; no email (the wifi-outage path) cannot", async () => {
  assert.strictEqual((await call("/api/finds/request", { method: "POST" })).status, 403);
  assert.strictEqual((await call("/api/finds/request", { method: "POST", headers: { "Cf-Access-Authenticated-User-Email": "kid@example.com" } })).status, 403);
  assert.strictEqual((await call("/api/finds/request", { method: "POST", headers: { "Cf-Access-Authenticated-User-Email": "sam@example.com" } })).status, 200);
  db.prepare("DELETE FROM paperwork_runs").run();
});

test("results become suggestions; Add fills only blanks and Undo puts them back; Dismiss and Restore", async () => {
  db.prepare("DELETE FROM paperwork_finds").run(); db.prepare("DELETE FROM paperwork_runs").run();
  const a = addItem({ name: "Fridge", brand: "LG", model: "LRYKC2606S", purchased_on: "2026-11-30", price: 3000 });
  const b = addItem({ name: "Washer", brand: "LG", model: "WM", purchased_on: "2025-01-31", price: 1500, manual_url: "https://mine.example/manual.pdf" });
  db.prepare("UPDATE items SET retired_on = '2025-01-01' WHERE id NOT IN (?, ?)").run(a, b);
  const claim = (await call("/api/runner/paperwork/claim", { method: "POST", headers: RUN() }));
  // the claim is a real HTTP call after 03:00 Central only; force the hour by claiming through the module when it is early
  const run = claim.body.run_id ? claim.body : pw.claim(db, noon);
  assert.deepStrictEqual(run.items.map((i) => i.id).sort(), [a, b].sort());
  const done = await call(`/api/runner/paperwork/${run.run_id}`, { method: "POST", headers: RUN(), body: { results: [
    { id: a, manual_url: "https://www.lg.com/fridge.pdf", warranty_months: 12, source_url: "https://www.lg.com/support", note: "1 year parts and labor" },
    { id: b, manual_url: "https://www.lg.com/washer.pdf", warranty_months: 12 }] } });
  assert.deepStrictEqual([done.body.found, done.body.checked], [2, 2]);
  const list = (await call("/api/finds")).body.pending;
  const fa = list.find((f) => f.item_id === a), fb = list.find((f) => f.item_id === b);
  assert.deepStrictEqual(fa.will_set, { manual_url: "https://www.lg.com/fridge.pdf", warranty_until: "2027-11-30" });
  assert.deepStrictEqual(fb.will_set, { warranty_until: "2026-01-31" }, "an existing manual link is never replaced; month math clamps");
  assert.strictEqual(fb.manual_url, null);
  const today = (await call("/api/today")).body.items.filter((i) => i.id.startsWith("find-"));
  assert.strictEqual(today.length, 2);
  assert.deepStrictEqual(today[0].actions.map((x) => x.label), ["Add", "Dismiss"]);

  assert.strictEqual((await call(`/api/finds/${fa.id}/apply`, { method: "POST", headers: ALEX, body: {} })).status, 200);
  let it = db.prepare("SELECT manual_url, warranty_until FROM items WHERE id = ?").get(a);
  assert.deepStrictEqual(it, { manual_url: "https://www.lg.com/fridge.pdf", warranty_until: "2027-11-30" });
  assert.strictEqual((await call(`/api/finds/${fa.id}/apply`, { method: "POST", body: {} })).status, 409, "not twice");
  assert.strictEqual((await call(`/api/finds/${fa.id}/undo`, { method: "POST", body: {} })).status, 200);
  it = db.prepare("SELECT manual_url, warranty_until FROM items WHERE id = ?").get(a);
  assert.deepStrictEqual(it, { manual_url: null, warranty_until: null });

  // an edit made after Add is not clobbered by Undo
  await call(`/api/finds/${fa.id}/apply`, { method: "POST", body: {} });
  db.prepare("UPDATE items SET warranty_until = '2030-01-01' WHERE id = ?").run(a);
  await call(`/api/finds/${fa.id}/undo`, { method: "POST", body: {} });
  assert.strictEqual(db.prepare("SELECT warranty_until FROM items WHERE id = ?").get(a).warranty_until, "2030-01-01");

  assert.strictEqual((await call(`/api/finds/${fb.id}/dismiss`, { method: "POST", body: {} })).status, 200);
  assert.ok(!(await call("/api/finds")).body.pending.some((f) => f.id === fb.id));
  assert.strictEqual((await call(`/api/finds/${fb.id}/restore`, { method: "POST", body: {} })).status, 200);
  assert.ok((await call("/api/finds")).body.pending.some((f) => f.id === fb.id));
});

test("a cross-site page cannot press the buttons, but the hub's own page can (Origin = X-Forwarded-Host), and a stale run id is refused", async () => {
  const f = db.prepare("SELECT id FROM paperwork_finds WHERE state = 'pending'").get();
  const post = (headers) => fetch(`${base}/api/finds/${f.id}/dismiss`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: "{}" });
  assert.strictEqual((await post({ Origin: "https://evil.example" })).status, 403);
  assert.strictEqual((await post({ Origin: "https://evil.example", "X-Forwarded-Host": "apps.family.example" })).status, 403, "a foreign Origin is still refused through the hub");
  const viaHub = await post({ Origin: "https://apps.family.example", "X-Forwarded-Host": "apps.family.example" });
  assert.strictEqual(viaHub.status, 200, "the hub's page, which the hub proxies with its own Host replaced");
  await call(`/api/finds/${f.id}/restore`, { method: "POST", body: {} });
  assert.strictEqual((await call("/api/runner/paperwork/9999", { method: "POST", headers: RUN(), body: { results: [] } })).status, 409);
});
