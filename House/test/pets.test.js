const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.HOUSE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "house-pets-"));
const { app, feed } = require("../src/server");
const pets = require("../src/pets");
const { db } = require("../src/db");

let base, s1, s2;
test.before(async () => {
  s1 = app.listen(0); s2 = feed.listen(0);
  await Promise.all([new Promise((r) => s1.once("listening", r)), new Promise((r) => s2.once("listening", r))]);
  base = `http://127.0.0.1:${s1.address().port}`;
});
test.after(() => { s1.close(); s2.close(); });

const j = async (url, opts = {}) => {
  const r = await fetch(base + url, { headers: { "Content-Type": "application/json", "Cf-Access-Authenticated-User-Email": "alex@example.com" }, ...opts });
  return { status: r.status, body: await r.json() };
};
const post = (u, b) => j(u, { method: "POST", body: JSON.stringify(b || {}) });
const put = (u, b) => j(u, { method: "PUT", body: JSON.stringify(b) });
const del = (u) => j(u, { method: "DELETE" });
const iso = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

test("status and age", () => {
  assert.deepStrictEqual(pets.status({ due_on: null }, "2026-10-30"), { status: "none", days_left: null });
  assert.deepStrictEqual(pets.status({ due_on: "2026-10-29" }, "2026-10-30"), { status: "overdue", days_left: -1 });
  assert.strictEqual(pets.status({ due_on: "2026-11-29" }, "2026-10-30").status, "soon");
  assert.strictEqual(pets.status({ due_on: "2026-12-01" }, "2026-10-30").status, "ok");
  assert.strictEqual(pets.ageText("2024-10-31", "2026-10-30"), "23 months");
  assert.strictEqual(pets.ageText("2020-03-01", "2026-10-30"), "6 years");
  assert.strictEqual(pets.ageText(null, "2026-10-30"), null);
});

test("add a pet and a repeating reminder; Done moves the date on and Undo puts it back", async () => {
  const p = await post("/api/pets", { name: "Maggie", species: "Dog", breed: "Lab mix" });
  assert.strictEqual(p.status, 201);
  const r = await post("/api/pet-reminders", { pet_id: p.body.id, title: "Rabies vaccine", kind: "vaccine", due_on: iso(3), every_months: 12 });
  assert.strictEqual(r.status, 201);
  const today = (await j("/api/today")).body.items.find((i) => i.id === `pet-${r.body.id}`);
  assert.ok(today, "due in 3 days shows on Today");
  assert.deepStrictEqual([today.actions[0].path, today.actions[0].undo.path], [`api/pet-reminders/${r.body.id}/done`, "api/pet-log/{id}"]);
  const done = await post(`/api/pet-reminders/${r.body.id}/done`, { cost: 45 });
  assert.strictEqual(done.status, 201);
  let m = (await j("/api/pets")).body.pets[0];
  assert.ok(m.reminders[0].due_on > iso(300), "next one is a year out");
  assert.deepStrictEqual([m.log.length, m.log[0].cost, m.log[0].done_by], [1, 45, "alex"]);
  assert.ok(!(await j("/api/today")).body.items.some((i) => i.id === `pet-${r.body.id}`), "no longer on Today");
  assert.strictEqual((await del(`/api/pet-log/${done.body.id}`)).status, 200);
  m = (await j("/api/pets")).body.pets[0];
  assert.deepStrictEqual([m.log.length, m.reminders[0].due_on], [0, iso(3)]);
  assert.ok((await j("/api/changes?since=2020-01-01")).body.changes.every((c) => !/Maggie/.test(c.what)), "an undone entry is not in what's new");
});

test("a one-off reminder clears its date when done; a manual edit stops Undo from rewinding", async () => {
  const p = (await j("/api/pets")).body.pets[0];
  const r = await post("/api/pet-reminders", { pet_id: p.id, title: "Dental cleaning", kind: "visit", due_on: iso(-2) });
  assert.strictEqual((await j("/api/today")).body.items.find((i) => i.id === `pet-${r.body.id}`).tone, "bad", "overdue is red");
  const d = await post(`/api/pet-reminders/${r.body.id}/done`, { date: iso(-1), notes: "teeth ok" });
  assert.strictEqual(d.body.due_on, null);
  await put(`/api/pet-reminders/${r.body.id}`, { due_on: iso(200) });
  await del(`/api/pet-log/${d.body.id}`);
  const rem = (await j("/api/pets")).body.pets[0].reminders.find((x) => x.id === r.body.id);
  assert.strictEqual(rem.due_on, iso(200), "the edit was kept");
});

test("visits with no reminder, validation, search, changes feed and delete cascade", async () => {
  const p = (await j("/api/pets")).body.pets[0];
  const v = await post(`/api/pets/${p.id}/log`, { title: "Nail trim", kind: "grooming", cost: "20" });
  assert.strictEqual(v.status, 201);
  assert.strictEqual((await post(`/api/pets/${p.id}/log`, { title: "Future", done_on: iso(5) })).status, 400);
  assert.strictEqual((await post(`/api/pets/${p.id}/log`, { title: "" })).status, 400);
  assert.strictEqual((await post("/api/pet-reminders", { pet_id: 9999, title: "x" })).status, 400, "no such pet");
  assert.strictEqual((await post("/api/pet-reminders", { pet_id: p.id, title: "x", kind: "magic" })).status, 400);
  assert.strictEqual((await post("/api/pet-reminders", { pet_id: p.id, title: "x", every_months: 0 })).status, 400);
  assert.strictEqual((await post("/api/pets", { species: "Dog" })).status, 400, "name required");
  assert.ok((await j("/api/search?q=maggie")).body.results.some((x) => x.kind === "Pet"));
  assert.ok((await j("/api/changes?since=2020-01-01")).body.changes.some((c) => c.what === "Maggie: Nail trim"));
  assert.strictEqual((await del(`/api/pets/${p.id}`)).status, 200);
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM pet_reminders").get().n, 0);
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM pet_log").get().n, 0);
});

test("the assistant manifest lists the pets tool", () => {
  const m = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "agent.json"), "utf8"));
  const t = m.tools.find((x) => x.name === "pets");
  assert.deepStrictEqual([t.path, t.risk, t.description.length < 600], ["/api/pets", "read", true]);
});
