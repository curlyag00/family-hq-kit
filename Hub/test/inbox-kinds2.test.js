/* B.5 follow-up kinds (2026-10-30): Lee's payment confirmation (Remodel), vehicle renewal (Vehicles), vet reminder (House pets). A fake app answers as all three. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubinboxk2-"));
process.env.INBOX_DIR = path.join(tmp, "data");
const { createInbox, cleanItem } = require("../src/inbox");

const seen = [];
let payments, vehicles, renewals, pets, tasks, items, down = false;
const fake = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (down) return req.destroy();
    seen.push({ method: req.method, url: req.url, email: req.headers["cf-access-authenticated-user-email"], body: body ? JSON.parse(body) : null });
    const send = (code, o) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
    if (req.url === "/api/state") return send(200, { payments });
    if (req.method === "GET" && req.url === "/api/vehicles") return send(200, vehicles);
    if (req.method === "GET" && req.url.startsWith("/api/vehicles/")) return send(200, { renewals });
    if (req.method === "GET" && req.url === "/api/pets") return send(200, { pets });
    if (req.method === "GET" && req.url === "/api/tasks") return send(200, tasks);
    if (req.method === "GET" && req.url === "/api/items") return send(200, items);
    if (req.method === "POST" && req.url === "/api/pets") return send(201, { id: 61 });
    if (req.method === "POST") return send(201, { id: 77 });
    send(200, { ok: true });
  });
});
let url;
const mk = () => createInbox({ dir: fs.mkdtempSync(path.join(tmp, "s-")), apps: () => ["remodel", "vehicles", "house"].map((key) => ({ key, name: key, target: url })) });
test.before(async () => { await new Promise((r) => fake.listen(0, "127.0.0.1", r)); url = `http://127.0.0.1:${fake.address().port}`; });
test.after(() => fake.close());
test.beforeEach(() => {
  seen.length = 0; down = false;
  payments = [{ id: "PAY-07", ref: "Invoice 45371", status: "pending", amount_cents: 200000, paid_on: null, notes: "from the invoice email" }];
  vehicles = [{ id: 1, name: "Jeep Wrangler 4xe" }, { id: 2, name: "Kia Telluride" }];
  renewals = [{ id: 5, kind: "registration", due_on: "2026-11-30" }];
  pets = [];
  items = [{ id: 5, name: "Downstairs thermostat", category: "HVAC", notes: "Nexia." }, { id: 6, name: "HVAC system", category: "HVAC", brand: "Trane", notes: "Two zones." }];
  tasks = [{ id: 2, title: "HVAC tune-up (pro)", item_name: "HVAC system", active: 1 }, { id: 17, title: "Drain Hot Water Heater", item_name: "Gas water heater", active: 1 }, { id: 9, title: "Clean range hood grease filters", item_name: "Range hood", active: 0 }];
});

const item = (kind, n, data, extra = {}) => ({ kind, source_key: `k${kind.length}${String(n).padStart(6, "0")}`, from: "x@example.com", subject: "Notice", date: "2026-10-28", view_url: "https://mail.google.com/mail/u/0/#all/abc123", data, ...extra });
const pay = (n, d = {}) => item("remodel_payment", n, { invoice_no: "45371", amount: 2287.5, paid_on: "2026-10-28", ...d });
const ren = (n, d = {}) => item("vehicle_renewal", n, { kind: "registration", vehicle: "Jeep Wrangler", title: "Registration", due_date: "2026-12-31", amount: 85, ...d });
const pet = (n, d = {}) => item("pet_reminder", n, { pet: "Maggie", title: "Rabies vaccine", kind: "vaccine", due_date: "2026-11-14", vet: "Keller Animal Hospital", species: "Dog", ...d });
const one = (it) => { const ib = mk(); ib.results({ scan_id: ib.claim().scan.id, items: [it] }); return [ib, ib.list().pending[0]]; };
const calls = () => seen.map((x) => `${x.method} ${x.url}`);

test("validation drops what cannot be used", () => {
  assert.strictEqual(cleanItem(pay(1, { invoice_no: "#45371" })).data.invoice_no, "45371", "a leading # is removed");
  assert.strictEqual(cleanItem(pay(2, { invoice_no: "<b>" })), null);
  assert.strictEqual(cleanItem(ren(1, { due_date: "soon" })), null, "no date, nothing to set");
  assert.strictEqual(cleanItem(ren(2, { kind: "oil change" })), null);
  assert.strictEqual(cleanItem(pet(1, { due_date: "" })), null);
  assert.strictEqual(cleanItem(pet(2, { pet: "" })), null);
  assert.strictEqual(cleanItem(pet(3, { kind: "magic", species: "Dragon" })).data.kind, "other");
  assert.strictEqual(cleanItem(pet(4, { species: "Dragon" })).data.species, null);
});

test("payment confirmation: settles the pending payment with the confirmed amount, and Undo puts it back", async () => {
  const [ib, it] = one(pay(1));
  assert.strictEqual(it.mode, "apply");
  const r = await ib.apply(it.id, "alex@example.com");
  assert.deepStrictEqual([r.status, r.ref, r.message], [200, "PAY-07", "Marked paid in Remodel"]);
  assert.deepStrictEqual(calls(), ["GET /api/state", "PUT /api/payments/PAY-07"]);
  assert.deepStrictEqual([seen[1].body.status, seen[1].body.paid_on, seen[1].body.amount_cents], ["cleared", "2026-10-28", 228750]);
  seen.length = 0;
  assert.strictEqual((await ib.unapply(it.id, "alex@example.com")).status, 200);
  assert.deepStrictEqual(calls(), ["PUT /api/payments/PAY-07"]);
  assert.deepStrictEqual([seen[0].body.status, seen[0].body.paid_on, seen[0].body.amount_cents, seen[0].body.notes], ["pending", null, 200000, "from the invoice email"]);
  assert.strictEqual(ib.list().pending.length, 1);
});

test("payment confirmation: no pending payment books a cleared one; already paid or no amount writes nothing", async () => {
  payments = [];
  let [ib, it] = one(pay(1));
  const r = await ib.apply(it.id, "d@x");
  assert.deepStrictEqual([r.status, r.ref], [200, "77"]);
  assert.deepStrictEqual([seen[1].method, seen[1].url, seen[1].body.status, seen[1].body.amount_cents, seen[1].body.ref], ["POST", "/api/payments", "cleared", 228750, "Invoice 45371"]);
  seen.length = 0;
  await ib.unapply(it.id, "d@x");
  assert.deepStrictEqual(calls(), ["DELETE /api/payments/77"]);

  payments = [{ id: "PAY-02", ref: "invoice 45371", status: "cleared", amount_cents: 1 }];
  [ib, it] = one(pay(2)); seen.length = 0;
  const dup = await ib.apply(it.id, "d@x");
  assert.deepStrictEqual([dup.status, /already marked paid/.test(dup.error), calls()], [409, true, ["GET /api/state"]]);

  payments = [];
  [ib, it] = one(pay(3, { amount: null })); seen.length = 0;
  const none = await ib.apply(it.id, "d@x");
  assert.deepStrictEqual([none.status, calls()], [409, ["GET /api/state"]]);
});

test("vehicle renewal: the make picks the car; an existing renewal of that kind gets the new date, Undo restores the old one", async () => {
  const [ib, it] = one(ren(1));
  const r = await ib.apply(it.id, "d@x");
  assert.deepStrictEqual([r.status, r.ref, r.message], [200, "5", "Jeep Wrangler 4xe: due date updated"]);
  assert.deepStrictEqual(calls(), ["GET /api/vehicles", "GET /api/vehicles/1", "PATCH /api/renewals/5"]);
  assert.deepStrictEqual(seen[2].body, { due_on: "2026-12-31" });
  seen.length = 0;
  await ib.unapply(it.id, "d@x");
  assert.deepStrictEqual([calls(), seen[0].body], [["PATCH /api/renewals/5"], { due_on: "2026-11-30" }]);
});

test("vehicle renewal: no renewal of that kind yet makes one (and Undo deletes it); the Telluride is told apart", async () => {
  renewals = [];
  const [ib, it] = one(ren(1, { vehicle: "Kia Telluride", kind: "inspection", title: null, amount: null }));
  const r = await ib.apply(it.id, "d@x");
  assert.deepStrictEqual([r.status, r.message], [200, "Added to Kia Telluride"]);
  assert.deepStrictEqual(calls(), ["GET /api/vehicles", "GET /api/vehicles/2", "POST /api/renewals"]);
  assert.deepStrictEqual([seen[2].body.vehicle_id, seen[2].body.kind, seen[2].body.due_on, seen[2].body.name, seen[2].body.every_months], [2, "inspection", "2026-12-31", "Inspection", 12]);
  seen.length = 0;
  await ib.unapply(it.id, "d@x");
  assert.deepStrictEqual(calls(), ["DELETE /api/renewals/77"]);
});

test("vehicle renewal: an email that does not say which car, or repeats the date we have, writes nothing", async () => {
  let [ib, it] = one(ren(1, { vehicle: null }));
  seen.length = 0;
  let r = await ib.apply(it.id, "d@x");
  assert.deepStrictEqual([r.status, /which vehicle/.test(r.error), calls()], [409, true, ["GET /api/vehicles"]]);
  [ib, it] = one(ren(2, { due_date: "2026-11-30" })); seen.length = 0;
  r = await ib.apply(it.id, "d@x");
  assert.deepStrictEqual([r.status, /already has/.test(r.error), seen.every((x) => x.method === "GET")], [409, true, true]);
});

test("pet reminder: a known pet gets the reminder; Undo deletes it", async () => {
  pets = [{ id: 9, name: "maggie", reminders: [] }];
  const [ib, it] = one(pet(1));
  const r = await ib.apply(it.id, "d@x");
  assert.deepStrictEqual([r.status, r.message], [200, "Added to maggie"]);
  assert.deepStrictEqual(calls(), ["GET /api/pets", "POST /api/pet-reminders"]);
  assert.deepStrictEqual([seen[1].body.pet_id, seen[1].body.title, seen[1].body.due_on, seen[1].body.kind, seen[1].body.every_months], [9, "Rabies vaccine", "2026-11-14", "vaccine", 12]);
  seen.length = 0;
  await ib.unapply(it.id, "d@x");
  assert.deepStrictEqual(calls(), ["DELETE /api/pet-reminders/77"]);
});

test("pet reminder: an unknown pet is made first, and Undo deletes the pet (its reminder goes with it)", async () => {
  const [ib, it] = one(pet(1, { pet: "Maggie" }));
  const r = await ib.apply(it.id, "d@x");
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(calls(), ["GET /api/pets", "POST /api/pets", "POST /api/pet-reminders"]);
  assert.deepStrictEqual([seen[1].body.name, seen[1].body.species, seen[1].body.vet], ["Maggie", "Dog", "Keller Animal Hospital"]);
  assert.strictEqual(seen[2].body.pet_id, 61);
  seen.length = 0;
  await ib.unapply(it.id, "d@x");
  assert.deepStrictEqual(calls(), ["DELETE /api/pets/61"]);
});

test("pet reminder: the same reminder twice is refused", async () => {
  pets = [{ id: 9, name: "Maggie", reminders: [{ title: "Rabies Vaccine", due_on: "2026-11-14" }] }];
  const [ib, it] = one(pet(1)); seen.length = 0;
  const r = await ib.apply(it.id, "d@x");
  assert.deepStrictEqual([r.status, calls()], [409, ["GET /api/pets"]]);
});

test("an app that is down: nothing is stored, and a made pet is not left behind", async () => {
  const [ib, it] = one(pay(1));
  down = true;
  assert.strictEqual((await ib.apply(it.id, "d@x")).status, 503);
  assert.strictEqual(ib.list().pending.length, 1);
});

const svc = (n, d = {}) => item("house_service", n, { vendor: "AirCo Air Conditioning, Heating and Plumbing", date: "2026-08-26", invoice_no: "#498951966", work: null, amount: null, ...d });

test("home service: an AC company's invoice logs the HVAC tune-up as done on the invoice date, Undo removes it", async () => {
  assert.strictEqual(cleanItem(svc(1)).data.invoice_no, "498951966");
  assert.strictEqual(cleanItem(svc(2, { date: "last week" })), null);
  const [ib, it] = one(svc(1));
  const r = await ib.apply(it.id, "d@x");
  assert.deepStrictEqual([r.status, r.message, r.ref], [200, 'Logged on "HVAC tune-up (pro)"', "77"]);
  assert.deepStrictEqual(calls(), ["GET /api/tasks", "POST /api/tasks/2/done"]);
  assert.deepStrictEqual([seen[1].body.done_on, seen[1].body.cost], ["2026-08-26", null]);
  assert.match(seen[1].body.notes, /invoice 498951966.*check the PDF/);
  seen.length = 0;
  await ib.unapply(it.id, "d@x");
  assert.deepStrictEqual(calls(), ["DELETE /api/completions/77"]);
});

test("home service: words in the work pick the task; a vendor that is not AC and no matching task writes nothing", async () => {
  let [ib, it] = one(svc(1, { vendor: "Bob's Plumbing", work: "Flushed the hot water heater", amount: 180 }));
  assert.strictEqual((await ib.apply(it.id, "d@x")).message, 'Logged on "Drain Hot Water Heater"');
  assert.strictEqual(seen[1].body.cost, 180);
  [ib, it] = one(svc(2, { vendor: "Bob's Plumbing", work: "Fixed the kitchen faucet" })); seen.length = 0;
  const r = await ib.apply(it.id, "d@x");
  assert.deepStrictEqual([r.status, calls()], [409, ["GET /api/tasks"]]);
  [ib, it] = one(svc(3, { vendor: "Dave's Heating", work: "range hood filters" })); seen.length = 0;
  assert.strictEqual((await ib.apply(it.id, "d@x")).message, 'Logged on "HVAC tune-up (pro)"', "a paused task is never picked");
});

test("home service: a repair is written into the notes of the thing fixed; Undo puts the old notes back", async () => {
  const [ib, it] = one(svc(1, { repair: true, work: "Replaced outdoor compressor, upstairs unit", amount: 2400 }));
  assert.match(it.title, /repair/);
  const r = await ib.apply(it.id, "d@x");
  assert.deepStrictEqual([r.status, r.message, r.ref], [200, 'Noted on "HVAC system"', "6"]);
  assert.deepStrictEqual(calls(), ["GET /api/items", "PUT /api/items/6"]);
  assert.match(seen[1].body.notes, /^Two zones\.\n2026-08-26: AirCo .*Replaced outdoor compressor.*invoice 498951966.*\$2400\.00/s);
  seen.length = 0;
  await ib.unapply(it.id, "d@x");
  assert.deepStrictEqual([calls(), seen[0].body], [["PUT /api/items/6"], { notes: "Two zones." }]);
  items = [];
  const [ib2, it2] = one(svc(2, { repair: true, work: "Replaced compressor" })); seen.length = 0;
  assert.strictEqual((await ib2.apply(it2.id, "d@x")).status, 409);
});
