const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.HOUSE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "house-test-"));
const { app, feed } = require("../src/server");

let base, feedBase, s1, s2;
test.before(async () => {
  s1 = app.listen(0); s2 = feed.listen(0);
  await Promise.all([new Promise((r) => s1.once("listening", r)), new Promise((r) => s2.once("listening", r))]);
  base = `http://127.0.0.1:${s1.address().port}`;
  feedBase = `http://127.0.0.1:${s2.address().port}`;
});
test.after(() => { s1.close(); s2.close(); });

const j = async (url, opts = {}) => {
  const r = await fetch(url, { headers: { "Content-Type": "application/json" }, ...opts });
  return { status: r.status, body: await r.json() };
};

test("seeded data loads and nothing is overdue before anything is logged", async () => {
  const { body } = await j(`${base}/api/due`);
  assert.strictEqual(body.state, "ok");
  assert.strictEqual(body.overdue, 0);
  assert.ok(body.unstarted > 10);
});

test("logging a task in the past makes it overdue, logging today clears it", async () => {
  const tasks = (await j(`${base}/api/tasks`)).body;
  const t = tasks.find((x) => x.title === "Test smoke & CO alarms");
  let r = await j(`${base}/api/tasks/${t.id}/done`, { method: "POST", body: JSON.stringify({ done_on: "2026-01-01" }) });
  assert.strictEqual(r.status, 201);
  let due = (await j(`${base}/api/due`)).body;
  assert.strictEqual(due.state, "attention");
  assert.ok(due.overdue_tasks[0].startsWith("Test smoke & CO alarms"));
  await j(`${base}/api/tasks/${t.id}/done`, { method: "POST", body: "{}" });
  due = (await j(`${base}/api/due`)).body;
  assert.strictEqual(due.overdue, 0);
});

test("validation rejects bad dates and future completions", async () => {
  let r = await j(`${base}/api/items`, { method: "POST", body: JSON.stringify({ name: "X", warranty_until: "next year" }) });
  assert.strictEqual(r.status, 400);
  r = await j(`${base}/api/tasks/1/done`, { method: "POST", body: JSON.stringify({ done_on: "2999-01-01" }) });
  assert.strictEqual(r.status, 400);
});

test("file upload round-trips and deleting the owner removes it", async () => {
  const item = (await j(`${base}/api/items`, { method: "POST", body: JSON.stringify({ name: "Fridge" }) })).body;
  const up = await fetch(`${base}/api/files?owner_type=item&owner_id=${item.id}&filename=receipt.pdf`, {
    method: "POST", headers: { "Content-Type": "application/pdf" }, body: Buffer.from("%PDF-1.4 test"),
  });
  assert.strictEqual(up.status, 201);
  const { id } = await up.json();
  const got = await fetch(`${base}/api/files/${id}`);
  assert.strictEqual(await got.text(), "%PDF-1.4 test");
  await j(`${base}/api/items/${item.id}`, { method: "DELETE" });
  assert.strictEqual((await fetch(`${base}/api/files/${id}`)).status, 404);
});

test("the LAN feed is read-only", async () => {
  assert.strictEqual((await fetch(`${feedBase}/api/due`)).status, 200);
  assert.strictEqual((await fetch(`${feedBase}/api/tasks`)).status, 404);
  assert.strictEqual((await fetch(`${feedBase}/api/items`, { method: "POST" })).status, 404);
  assert.strictEqual((await fetch(`${feedBase}/`)).status, 404);
});

test("nightly snapshot is a readable copy", async () => {
  const Database = require("better-sqlite3");
  const dest = await require("../src/backup").snapshot();
  const copy = new Database(dest, { readonly: true });
  assert.strictEqual(copy.pragma("integrity_check", { simple: true }), "ok");
  assert.ok(copy.prepare("SELECT COUNT(*) n FROM items").get().n > 5);
  copy.close();
});

test("project backlog fields: imported rows, validation", async () => {
  const ps = (await j(`${base}/api/projects`)).body;
  const kitchen = ps.find((p) => p.name === "Kitchen remodel");
  // $100,000 is the kitchen's ESTIMATE now (migration 004): no budget / expenses any more
  assert.deepStrictEqual([kitchen.cost_low, kitchen.cost_high, kitchen.budget, kitchen.cost_mid], [100000, 100000, null, 100000]);
  // migration 005: the kitchen project links to the Remodel app (relative) and is in progress
  assert.deepStrictEqual([kitchen.link, kitchen.status], ["../remodel/", "active"]);
  assert.strictEqual(ps.filter((p) => p.category).length, 19);
  const windows = ps.find((p) => p.name.startsWith("Window replacement"));
  assert.deepStrictEqual([windows.method, windows.cost_low, windows.cost_high, windows.status], ["contractor", 13800, 20700, "planning"]);
  let r = await j(`${base}/api/projects`, { method: "POST", body: JSON.stringify({ name: "X", method: "magic" }) });
  assert.strictEqual(r.status, 400);
  r = await j(`${base}/api/projects`, { method: "POST", body: JSON.stringify({ name: "Deck", category: "Outdoor", method: "diy", cost_low: 500, cost_high: 900 }) });
  assert.strictEqual(r.status, 201);
});

test("estimates drive the summary; spend tracking is gone", async () => {
  const ps = (await j(`${base}/api/projects`)).body;
  const open = ps.filter((p) => p.status === "planning" || p.status === "active");
  const sum = (f) => open.reduce((t, p) => t + f(p), 0);
  const sm = (await j(`${base}/api/summary`)).body;
  assert.strictEqual(sm.backlog.open, open.length);
  assert.strictEqual(sm.backlog.est_total, sum((p) => p.cost_mid));
  assert.strictEqual(sm.backlog.est_low, sum((p) => p.cost_low ?? p.cost_high ?? 0));
  assert.ok(sm.backlog.est_high > sm.backlog.est_low);
  assert.strictEqual(ps.find((p) => p.name.startsWith("Gutter guards")).cost_mid, 325);
  // single-figure estimate: midpoint is the figure itself
  const one = (await j(`${base}/api/projects`, { method: "POST", body: JSON.stringify({ name: "One figure", cost_low: 400 }) })).body;
  assert.strictEqual((await j(`${base}/api/projects/${one.id}`)).body.cost_mid, 400);
  // no totals / expenses in a project, and no expenses endpoint
  const d = (await j(`${base}/api/projects/${one.id}`)).body;
  assert.ok(!("totals" in d) && !("expenses" in d));
  assert.strictEqual((await j(`${base}/api/expenses`, { method: "POST", body: JSON.stringify({ project_id: 1, description: "x", amount: 1 }) })).status, 404);
});

test("today lists overdue upkeep with a Done action that the undo path reverses", async () => {
  const tasks = (await j(`${base}/api/tasks`)).body;
  const t = tasks.find((x) => x.times_done === 0 && x.active);
  await j(`${base}/api/tasks/${t.id}/done`, { method: "POST", body: JSON.stringify({ done_on: "2025-01-01" }) });
  let today = (await j(`${base}/api/today`)).body;
  const item = today.items.find((i) => i.id === `task-${t.id}`);
  assert.ok(item, "overdue task is on Today");
  assert.strictEqual(item.tone, "bad");
  const a = item.actions[0];
  const r = await j(`${base}/${a.path}`, { method: a.method, body: JSON.stringify(a.body) });
  assert.strictEqual(r.status, 201);
  today = (await j(`${base}/api/today`)).body;
  assert.ok(!today.items.some((i) => i.id === item.id), "done task drops off");
  const u = await j(`${base}/${a.undo.path.replace("{id}", r.body.id)}`, { method: a.undo.method });
  assert.strictEqual(u.status, 200);
  today = (await j(`${base}/api/today`)).body;
  assert.ok(today.items.some((i) => i.id === item.id), "undo puts it back");
});

test("inventory: rooms seeded, items valued at replacement cost x qty, rename carries items, exports", async () => {
  let inv = (await j(`${base}/api/inventory`)).body;
  const kitchen = inv.rooms.find((r) => r.name === "Kitchen");
  assert.ok(kitchen && inv.rooms.some((r) => r.name === "Garage"));
  const a = await j(`${base}/api/items`, { method: "POST", body: JSON.stringify({ name: "Sofa", category: "Furniture", room: "Living Room", price: 900, replacement_cost: 1500, qty: 1 }) });
  const b = await j(`${base}/api/items`, { method: "POST", body: JSON.stringify({ name: "Bar stool", category: "Furniture", room: "Living Room", price: 100, qty: 3 }) });
  assert.strictEqual(a.status, 201);
  inv = (await j(`${base}/api/inventory`)).body;
  const living = inv.rooms.find((r) => r.name === "Living Room");
  assert.strictEqual(living.total, 1500 + 300, "replacement cost wins; price is the fallback; qty multiplies");
  const r = await j(`${base}/api/rooms/${living.id}`, { method: "PUT", body: JSON.stringify({ name: "Family Room" }) });
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await j(`${base}/api/items/${a.body.id}`)).body.room, "Family Room");
  assert.strictEqual((await j(`${base}/api/rooms`, { method: "POST", body: JSON.stringify({ name: "Garage" }) })).status, 400, "duplicate room");
  const csv = await (await fetch(`${base}/api/inventory/export.csv`)).text();
  assert.match(csv, /Family Room,Bar stool,Furniture,,,,3,,100,,300/);
  const html = await (await fetch(`${base}/api/inventory/export.html`)).text();
  assert.match(html, /Home inventory/);
  assert.match(html, /Family Room/);
  await j(`${base}/api/items/${b.body.id}`, { method: "DELETE" });
});

test("changes: needs a since date, and lists a completed task newest first", async () => {
  assert.strictEqual((await j(`${base}/api/changes`)).status, 400);
  assert.strictEqual((await j(`${base}/api/changes?since=last-week`)).status, 400);
  const tasks = (await j(`${base}/api/tasks`)).body;
  const done = await j(`${base}/api/tasks/${tasks[0].id}/done`, { method: "POST", body: JSON.stringify({}) });
  assert.ok(done.status === 200 || done.status === 201, `done -> ${done.status}`);
  const c = (await j(`${base}/api/changes?since=2020-01-01`)).body;
  assert.strictEqual(c.since, "2020-01-01");
  assert.ok(c.changes.some((x) => x.what === `Done: ${tasks[0].title}`));
  assert.deepStrictEqual((await j(`${base}/api/changes?since=2999-01-01`)).body.changes, []);
});

test("decision notebook: installed price, musts, weighted score, rank, pick, add to Things, files", async () => {
  const post = (u, b) => j(`${base}${u}`, { method: "POST", body: JSON.stringify(b) });
  const put = (u, b) => j(`${base}${u}`, { method: "PUT", body: JSON.stringify(b) });
  const d = (await j(`${base}/api/decisions`, { method: "POST", headers: { "Content-Type": "application/json", "Cf-Access-Authenticated-User-Email": "alex@example.com" }, body: JSON.stringify({ title: "New dishwasher", constraints: "24 in. opening" }) })).body;
  assert.ok(d.id);
  assert.strictEqual((await post("/api/decision-criteria", { decision_id: d.id, name: "X", kind: "maybe" })).status, 400);
  assert.strictEqual((await post("/api/decision-criteria", { decision_id: d.id, name: "X", weight: 9 })).status, 400);
  assert.strictEqual((await post("/api/decision-options", { decision_id: d.id, name: "X", url: "javascript:alert(1)" })).status, 400);
  const fits = (await post("/api/decision-criteria", { decision_id: d.id, name: "Fits 24 in.", kind: "must" })).body.id;
  const quiet = (await post("/api/decision-criteria", { decision_id: d.id, name: "Quiet", kind: "nice", weight: 4 })).body.id;
  const rack = (await post("/api/decision-criteria", { decision_id: d.id, name: "Third rack", kind: "nice", weight: 1 })).body.id;
  const bosch = (await post("/api/decision-options", { decision_id: d.id, name: "Bosch 800", price: 1000, accessories: 100, install: 200, url: "https://www.bosch-home.com/us" })).body.id;
  const ge = (await post("/api/decision-options", { decision_id: d.id, name: "GE Profile", price: 800 })).body.id;
  const kd = (await post("/api/decision-options", { decision_id: d.id, name: "KitchenAid" })).body.id;
  const score = (option_id, criterion_id, s) => put(`/api/decisions/${d.id}/scores`, { option_id, criterion_id, score: s });
  assert.strictEqual((await score(bosch, fits, 2)).status, 400, "a must is 1 or 0");
  assert.strictEqual((await score(bosch, quiet, 6)).status, 400);
  assert.strictEqual((await put(`/api/decisions/${d.id + 999}/scores`, { option_id: bosch, criterion_id: fits, score: 1 })).status, 404, "option must be in this decision");
  for (const [o, c, s] of [[bosch, fits, 1], [bosch, quiet, 5], [bosch, rack, 0], [ge, fits, 0], [ge, quiet, 5], [ge, rack, 5], [kd, quiet, 2]]) assert.strictEqual((await score(o, c, s)).status, 200);
  let full = (await j(`${base}/api/decisions/${d.id}`)).body;
  const by = Object.fromEntries(full.options.map((o) => [o.name, o]));
  assert.strictEqual(by["Bosch 800"].installed, 1100 * 1.0825 + 200);
  assert.strictEqual(by["KitchenAid"].installed, null);
  assert.deepStrictEqual([by["Bosch 800"].must, by["GE Profile"].must, by["KitchenAid"].must], ["pass", "fail", "unknown"]);
  assert.deepStrictEqual(by["GE Profile"].failed, ["Fits 24 in."]);
  assert.strictEqual(by["Bosch 800"].score, Math.round((5 * 4 + 0) / 25 * 100));
  assert.strictEqual(by["GE Profile"].score, 100);
  assert.deepStrictEqual(full.options.sort((a, b) => a.rank - b.rank).map((o) => o.name), ["Bosch 800", "KitchenAid", "GE Profile"], "a failed must ranks last, whatever its score");
  assert.strictEqual(full.created_by, "alex");
  // Clearing a score.
  await score(kd, quiet, null);
  assert.strictEqual((await j(`${base}/api/decisions/${d.id}`)).body.options.find((o) => o.id === kd).scored, 0);

  assert.strictEqual((await post(`/api/decisions/${d.id}/to-things`, {})).status, 400, "nothing picked yet");
  assert.strictEqual((await post(`/api/decisions/${d.id}/decide`, { option_id: bosch, why: "Quietest that fits" })).status, 200);
  full = (await j(`${base}/api/decisions/${d.id}`)).body;
  assert.deepStrictEqual([full.status, full.picked_name, full.why], ["decided", "Bosch 800", "Quietest that fits"]);
  const t = await post(`/api/decisions/${d.id}/to-things`, {});
  assert.strictEqual(t.status, 201);
  const item = (await j(`${base}/api/items/${t.body.id}`)).body;
  assert.deepStrictEqual([item.name, item.price], ["Bosch 800", 1000]);
  assert.match(item.notes, /Why: Quietest that fits/);
  assert.strictEqual((await post(`/api/decisions/${d.id}/to-things`, {})).status, 400, "only once");
  assert.ok((await j(`${base}/api/changes?since=2020-01-01`)).body.changes.some((c) => c.what === "Decided: New dishwasher (Bosch 800)"));
  assert.ok((await j(`${base}/api/search?q=dishwasher`)).body.results.some((r) => r.kind === "Decision" && r.link === `#decisions/${d.id}`));
  const list = (await j(`${base}/api/decisions`)).body;
  assert.deepStrictEqual(list.find((x) => x.id === d.id), { ...list.find((x) => x.id === d.id), status: "decided", picked_name: "Bosch 800", options: 3, criteria: 3 });

  // Reopen keeps the why; deleting the decision takes its criteria, options, scores and files with it.
  await post(`/api/decisions/${d.id}/decide`, { option_id: null });
  full = (await j(`${base}/api/decisions/${d.id}`)).body;
  assert.deepStrictEqual([full.status, full.picked_option_id, full.why], ["open", null, "Quietest that fits"]);
  const up = await fetch(`${base}/api/files?owner_type=decision&owner_id=${d.id}&filename=quote.pdf`, { method: "POST", headers: { "Content-Type": "application/pdf" }, body: Buffer.from("%PDF-1.4 quote") });   // CR-18: a PDF must start %PDF-
  assert.strictEqual(up.status, 201);
  const fileId = (await up.json()).id;
  assert.strictEqual((await j(`${base}/api/decisions/${d.id}`, { method: "DELETE" })).status, 200);
  assert.strictEqual((await fetch(`${base}/api/files/${fileId}`)).status, 404);
  const { db } = require("../src/db");
  assert.strictEqual(db.prepare("SELECT COUNT(*) FROM decision_options WHERE decision_id=?").pluck().get(d.id), 0);
  assert.strictEqual(db.prepare("SELECT COUNT(*) FROM decision_scores WHERE option_id IN (?,?,?)").pluck().get(bosch, ge, kd), 0);
  assert.strictEqual((await j(`${base}/api/items/${t.body.id}`)).status, 200, "the thing it became stays");
});

test("me says whether Deals can be opened (Alex only)", async () => {
  const me = async (email) => (await j(`${base}/api/me`, { headers: email ? { "Cf-Access-Authenticated-User-Email": email } : {} })).body;
  const slim = ({ user, deals }) => ({ user, deals });   // /api/me also carries name + people since HS-4 (covered in hs345.test.js)
  assert.deepStrictEqual(slim(await me("alex@example.com")), { user: "alex", deals: true });
  assert.deepStrictEqual(slim(await me("sam@example.com")), { user: "sam", deals: false });
  assert.deepStrictEqual(slim(await me(null)), { user: null, deals: false });
});

test("the paperwork runner's token file exists as soon as the app starts (the runner reads it before it ever calls)", () => {
  const f = path.join(process.env.HOUSE_DATA_DIR, "runner-token.txt");
  assert.ok(fs.existsSync(f));
  assert.ok(fs.readFileSync(f, "utf8").trim().length >= 32);
});

test("HS-1: skip this time moves the clock without counting as done; start-clock estimates a never-logged task once; neither counts in times_done", async () => {
  const send = (u, m, b) => j(base + u, { method: m, body: b === undefined ? undefined : JSON.stringify(b) });
  const mk = await send("/api/tasks", "POST", { title: "HS1 filter", every_n: 3, every_unit: "month" });
  const id = mk.body.id;
  const task = async () => (await send("/api/summary", "GET")).body.tasks.find((t) => t.id === id);
  assert.strictEqual((await task()).status, "unstarted");
  assert.strictEqual((await send(`/api/tasks/${id}/start-clock`, "POST", { days_ago: 400000 })).status, 400);
  const sc = await send(`/api/tasks/${id}/start-clock`, "POST", { days_ago: 150 });
  assert.strictEqual(sc.status, 201);
  let t = await task();
  assert.strictEqual(t.status, "overdue"); assert.strictEqual(t.times_done, 0, "an estimate is not a real completion");
  assert.strictEqual((await send(`/api/tasks/${id}/start-clock`, "POST", { days_ago: 10 })).status, 409, "only a task with no history");
  const sk = await send(`/api/tasks/${id}/skip`, "POST", {});
  assert.strictEqual(sk.status, 201);
  t = await task();
  assert.ok(t.status === "ok" && t.times_done === 0, "skipping restarts the clock today without pretending it was done: " + JSON.stringify(t));
  const hist = (await send(`/api/tasks/${id}/history`, "GET")).body;
  assert.deepStrictEqual(hist.map((c) => c.kind).sort(), ["estimate", "skipped"]);
  assert.strictEqual((await send(`/api/completions/${sk.body.id}`, "DELETE")).status, 200, "a skip can be undone");
  assert.strictEqual((await task()).status, "overdue");
});

test("HS-2: warranties ending within 90 days are on Today, one each, warn inside 30; no date, no item; /api/due unchanged", async () => {
  const day = (n) => require("../src/schedule").addDays(require("../src/schedule").today(), n);   // the household date (Chicago), not UTC: after 18:00 Central the two differ
  const mk = async (name, until) => (await j(`${base}/api/items`, { method: "POST", body: JSON.stringify({ name, warranty_until: until }) })).body;
  const soon = await mk("HS2 oven", day(20)), later = await mk("HS2 fridge", day(80)), far = await mk("HS2 washer", day(200)), none = await mk("HS2 lamp", null);
  const t = (await j(`${base}/api/today`)).body.items.filter((i) => i.id.startsWith("warranty-"));
  const by = (id) => t.filter((i) => i.id === `warranty-${id}`);
  assert.strictEqual(by(soon.id).length, 1); assert.strictEqual(by(soon.id)[0].tone, "warn"); assert.match(by(soon.id)[0].detail, /ends in 20 days/);
  assert.strictEqual(by(later.id).length, 1); assert.strictEqual(by(later.id)[0].tone, "", "80 days out is shown but not yet a warning");
  assert.strictEqual(by(far.id).length, 0, "200 days out stays off Today");
  assert.strictEqual(by(none.id).length, 0, "no end date, no item");
  assert.strictEqual(by(soon.id)[0].link, `#things/${soon.id}`, "HS2-1: opens that thing");
  const due = (await j(`${feedBase}/api/due`)).body;
  assert.ok("warranties_expiring" in due, "the Home Assistant feed keeps its shape");
});


test("HS2-8: a deleted thing keeps its receipt in the trash and Restore brings the thing, its upkeep link and the file back", async () => {
  const item = (await j(`${base}/api/items`, { method: "POST", body: JSON.stringify({ name: "Oven" }) })).body;
  const task = (await j(`${base}/api/tasks`, { method: "POST", body: JSON.stringify({ title: "Clean oven", every_n: 6, every_unit: "month", item_id: item.id }) })).body;
  const up = await fetch(`${base}/api/files?owner_type=item&owner_id=${item.id}&filename=receipt.pdf`, {
    method: "POST", headers: { "Content-Type": "application/pdf" }, body: Buffer.from("%PDF-1.4 oven"),
  });
  const { id: fileId } = await up.json();
  const del = (await j(`${base}/api/items/${item.id}`, { method: "DELETE" })).body;
  assert.ok(del.trash, "the delete answers with a trash id");
  assert.strictEqual((await fetch(`${base}/api/files/${fileId}`)).status, 404);
  assert.ok((await j(`${base}/api/trash`)).body.some((r) => r.id === del.trash && r.label === "Oven"));
  const back = await j(`${base}/api/trash/${del.trash}/restore`, { method: "POST", body: "{}" });
  assert.strictEqual(back.status, 200);
  assert.strictEqual((await j(`${base}/api/items/${item.id}`)).body.name, "Oven");
  assert.strictEqual(await (await fetch(`${base}/api/files/${fileId}`)).text(), "%PDF-1.4 oven");
  const t = (await j(`${base}/api/tasks`)).body.find((x) => x.id === task.id);
  assert.strictEqual(t.item_id, item.id, "the upkeep task is linked to it again");
  assert.strictEqual((await j(`${base}/api/trash/${del.trash}/restore`, { method: "POST", body: "{}" })).status, 409, "a second restore is refused");
});

test("HS2-11: the file check lists a record with no file and a file with no record, and deletes nothing", async () => {
  const item = (await j(`${base}/api/items`, { method: "POST", body: JSON.stringify({ name: "Lamp" }) })).body;
  const up = await fetch(`${base}/api/files?owner_type=item&owner_id=${item.id}&filename=a.pdf`, { method: "POST", headers: { "Content-Type": "application/pdf" }, body: Buffer.from("%PDF-1.4 a") });
  const { id } = await up.json();
  const { FILES_DIR } = require("../src/db");
  const stored = require("../src/db").db.prepare("SELECT stored_name FROM files WHERE id=?").pluck().get(id);
  require("fs").writeFileSync(require("path").join(FILES_DIR, "stray-test-file.bin"), "x");
  let r = (await j(`${base}/api/files/orphans`)).body;
  assert.ok(r.stray.includes("stray-test-file.bin") && !r.missing.some((m) => m.id === id));
  require("fs").rmSync(require("path").join(FILES_DIR, stored));
  r = (await j(`${base}/api/files/orphans`)).body;
  assert.ok(r.missing.some((m) => m.id === id && m.filename === "a.pdf"));
  require("fs").rmSync(require("path").join(FILES_DIR, "stray-test-file.bin"), { force: true });
});


test("HS2-4: Read this photo: request, runner claim and answer, suggestion, Fill in blanks only fills blanks", async () => {
  const fs = require("fs"), path = require("path");
  const { DATA_DIR } = require("../src/db");
  const token = fs.readFileSync(path.join(DATA_DIR, "runner-token.txt"), "utf8").trim();
  const run = (url, body) => j(`${base}${url}`, { method: "POST", headers: { "Content-Type": "application/json", "X-Runner-Token": token }, body: JSON.stringify(body || {}) });
  const item = (await j(`${base}/api/items`, { method: "POST", body: JSON.stringify({ name: "Water heater", brand: "Rheem" }) })).body;
  const up = await fetch(`${base}/api/files?owner_type=item&owner_id=${item.id}&filename=plate.jpg`, { method: "POST", headers: { "Content-Type": "image/jpeg" }, body: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) });
  const { id: fileId } = await up.json();
  const pdf = await (await fetch(`${base}/api/files?owner_type=item&owner_id=${item.id}&filename=m.pdf`, { method: "POST", headers: { "Content-Type": "application/pdf" }, body: Buffer.from("%PDF-1.4") })).json();

  assert.strictEqual((await j(`${base}/api/items/${item.id}/read-photo`, { method: "POST", body: JSON.stringify({ file_id: pdf.id }) })).status, 400, "only images");
  assert.strictEqual((await j(`${base}/api/items/${item.id}/read-photo`, { method: "POST", body: JSON.stringify({ file_id: 99999 }) })).status, 404);
  const asked = await j(`${base}/api/items/${item.id}/read-photo`, { method: "POST", body: JSON.stringify({ file_id: fileId }) });
  assert.strictEqual(asked.status, 200);
  assert.strictEqual((await j(`${base}/api/items/${item.id}/read-photo`, { method: "POST", body: JSON.stringify({ file_id: fileId }) })).status, 409, "one open read per photo");

  assert.strictEqual((await j(`${base}/api/runner/nameplate/claim`, { method: "POST", body: "{}" })).status, 403, "the runner door needs the token");
  const job = (await run("/api/runner/nameplate/claim")).body;
  assert.strictEqual(job.read_id, asked.body.id);
  assert.strictEqual(job.mime, "image/jpeg");
  assert.strictEqual(Buffer.from(job.image_b64, "base64").length, 4);
  assert.strictEqual((await run("/api/runner/nameplate/claim")).body.read_id, null, "nothing else waiting");

  const done = await run(`/api/runner/nameplate/${job.read_id}`, { result: { brand: "Rheem <b>", model: "XE50T10", serial: "A123456789", made_on: "2019-03-01", note: "from the label" } });
  assert.strictEqual(done.status, 200);
  let reads = (await j(`${base}/api/items/${item.id}/reads`)).body;
  assert.strictEqual(reads[0].state, "done");
  assert.deepStrictEqual(Object.keys(reads[0].will_set).sort(), ["model", "serial"], "the brand is already filled in, so only blanks");
  const applied = await j(`${base}/api/reads/${reads[0].id}/apply`, { method: "POST", body: "{}" });
  assert.strictEqual(applied.status, 200);
  const after = (await j(`${base}/api/items/${item.id}`)).body;
  assert.strictEqual(after.brand, "Rheem", "an existing value is never replaced");
  assert.strictEqual(after.model, "XE50T10"); assert.strictEqual(after.serial, "A123456789");
  assert.strictEqual((await j(`${base}/api/reads/${reads[0].id}/apply`, { method: "POST", body: "{}" })).status, 409);

  const up2 = await (await fetch(`${base}/api/files?owner_type=item&owner_id=${item.id}&filename=blur.jpg`, { method: "POST", headers: { "Content-Type": "image/jpeg" }, body: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) })).json();
  await j(`${base}/api/items/${item.id}/read-photo`, { method: "POST", body: JSON.stringify({ file_id: up2.id }) });
  const job2 = (await run("/api/runner/nameplate/claim")).body;
  await run(`/api/runner/nameplate/${job2.read_id}`, { result: { brand: null, model: null, serial: null } });
  reads = (await j(`${base}/api/items/${item.id}/reads`)).body;
  assert.strictEqual(reads[0].state, "failed");
  assert.match(reads[0].error, /Nothing readable/);
});

test("HS2-4: ten photo reads a day, then a plain refusal", async () => {
  const item = (await j(`${base}/api/items`, { method: "POST", body: JSON.stringify({ name: "Limit test" }) })).body;
  const ids = [];
  for (let n = 0; n < 12; n++) {
    const up = await (await fetch(`${base}/api/files?owner_type=item&owner_id=${item.id}&filename=p${n}.jpg`, { method: "POST", headers: { "Content-Type": "image/jpeg" }, body: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) })).json();
    ids.push(up.id);
  }
  const codes = [];
  for (const id of ids) codes.push((await j(`${base}/api/items/${item.id}/read-photo`, { method: "POST", body: JSON.stringify({ file_id: id }) })).status);
  assert.ok(codes.includes(429), `some request was refused for the daily limit: ${codes.join(",")}`);
});

test("I2-3: deleting an upkeep task and a room is undoable from Recently deleted", async () => {
  const mk = await j(`${base}/api/tasks`, { method: "POST", body: JSON.stringify({ title: "Trash me", every_n: 1, every_unit: "month" }) });
  assert.strictEqual(mk.status, 201);
  const del = (await j(`${base}/api/tasks/${mk.body.id}`, { method: "DELETE" })).body;
  assert.ok(del.trash);
  const list = async () => (await j(`${base}/api/due`)).body;
  assert.ok(!JSON.stringify(await list()).includes("Trash me"), "gone from the due feed while deleted");
  assert.ok((await j(`${base}/api/trash`)).body.some((r) => r.id === del.trash && r.table_name === "tasks" && r.label === "Trash me"));
  assert.strictEqual((await j(`${base}/api/trash/${del.trash}/restore`, { method: "POST", body: "{}" })).status, 200);
  const room = await j(`${base}/api/rooms`, { method: "POST", body: JSON.stringify({ name: "Trash room" }) });
  const dr = (await j(`${base}/api/rooms/${room.body.id}`, { method: "DELETE" })).body;
  assert.ok(dr.trash);
  assert.strictEqual((await j(`${base}/api/trash/${dr.trash}/restore`, { method: "POST", body: "{}" })).status, 200);
});

// CR-3 (2026-12-07): the manual link is drawn as a link on the thing's sheet; only https (or nothing) is stored.
test("a thing's manual link must be https: javascript: and http are refused, https and blank are kept", async () => {
  const add = await j(`${base}/api/items`, { method: "POST", body: JSON.stringify({ name: "Link test", manual_url: "https://www.example.com/manual.pdf" }) });
  assert.strictEqual(add.status, 201);
  const id = add.body.id;
  const get = async () => (await j(`${base}/api/items/${id}`)).body.manual_url;
  assert.strictEqual(await get(), "https://www.example.com/manual.pdf");
  for (const bad of ["javascript:alert(1)", " JavaScript:alert(1)", "http://example.com/m.pdf", "data:text/html,x", "https://x.example/a b"]) {
    assert.strictEqual((await j(`${base}/api/items/${id}`, { method: "PUT", body: JSON.stringify({ manual_url: bad }) })).status, 400, bad);
    assert.strictEqual((await j(`${base}/api/items`, { method: "POST", body: JSON.stringify({ name: "Bad", manual_url: bad }) })).status, 400, bad);
  }
  assert.strictEqual(await get(), "https://www.example.com/manual.pdf", "a refused edit changes nothing");
  assert.strictEqual((await j(`${base}/api/items/${id}`, { method: "PUT", body: JSON.stringify({ manual_url: "" }) })).status, 200, "blank clears it");
  await j(`${base}/api/items/${id}`, { method: "DELETE" });
});
