/* B.5 follow-up kinds: a booking confirmation (Trips) and a purchase receipt (House). Fake Trips and House receive the Add calls as Alex. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubinboxk-"));
process.env.INBOX_DIR = path.join(tmp, "data");
const { createInbox, cleanItem } = require("../src/inbox");

const seen = [];
let trips = [{ id: 3, name: "Ski trip", start_on: "2026-12-19", end_on: "2026-12-24" }, { id: 4, name: "Beach week", start_on: "2027-06-20", end_on: "2027-06-27" }];
let down = false;
const fake = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (down) return req.destroy();
    seen.push({ method: req.method, url: req.url, email: req.headers["cf-access-authenticated-user-email"], body: body ? JSON.parse(body) : null });
    res.writeHead(req.method === "POST" ? 201 : 200, { "content-type": "application/json" });
    if (req.method === "GET" && req.url === "/api/state") return res.end(JSON.stringify({ trips }));
    res.end(JSON.stringify({ id: req.url.includes("bookings") ? 88 : 51 }));
  });
});
let url;
const mk = () => createInbox({ dir: fs.mkdtempSync(path.join(tmp, "s-")), apps: () => [{ key: "trips", name: "Trips", target: url }, { key: "house", name: "House", target: url }] });
test.before(async () => { await new Promise((r) => fake.listen(0, "127.0.0.1", r)); url = `http://127.0.0.1:${fake.address().port}`; });
test.after(() => fake.close());

const booking = (n, data = {}, extra = {}) => ({ kind: "trip_booking", source_key: `bk${String(n).padStart(6, "0")}`, from: "reservations@airline.example", subject: "Your itinerary", date: "2026-10-20",
  view_url: "https://mail.google.com/mail/u/0/#all/abc123", data: { kind: "flight", title: "American 1234 DFW to AVL", provider: "American Airlines", confirmation: "QX7P2L", starts_at: "2027-06-20T09:15", ends_at: "2027-06-20T12:05", cost: 612.4, ...data }, ...extra });
const purchase = (n, data = {}) => ({ kind: "house_purchase", source_key: `pu${String(n).padStart(6, "0")}`, from: "orders@store.example", subject: "Your order", date: "2026-10-21",
  view_url: "https://mail.google.com/mail/u/0/#all/def456", data: { name: "LG 65 inch OLED TV", category: "Electronics", brand: "LG", model: "OLED65C4PUA", vendor: "Best Buy", price: 1299.99, purchased_on: "2026-10-20", ...data } });

test("validation: bookings and purchases keep typed fields; the odd is dropped", () => {
  const b = cleanItem(booking(1, { confirmation: "qx7p2l", cost: "612.40", kind: "spaceship" }));
  assert.deepStrictEqual([b.data.confirmation, b.data.cost, b.data.kind, b.topic], ["QX7P2L", 612.4, "other", "booking:qx7p2l"]);
  assert.strictEqual(cleanItem(booking(2, { title: "" })), null);
  assert.strictEqual(cleanItem(booking(3, { starts_at: "next Tuesday" })), null);
  assert.strictEqual(cleanItem(booking(4, { starts_at: "2027-02-30" })), null, "an impossible date");
  assert.strictEqual(cleanItem(booking(5, { confirmation: "not a code <b>" })).data.confirmation, null);
  assert.strictEqual(cleanItem(booking(6, { confirmation: null })).topic, "booking:american 1234 dfw to avl@2027-06-20T09:15");
  assert.strictEqual(cleanItem(booking(7, { cost: -5 })).data.cost, null);
  const p = cleanItem(purchase(1, { category: "Weapons", price: "abc", purchased_on: "yesterday", name: "TV <script>" }));
  assert.deepStrictEqual([p.data.category, p.data.price, p.data.purchased_on, p.data.name], ["Other", null, null, "TV script"]);
  assert.strictEqual(cleanItem(purchase(2, { name: "" })), null);
});

test("Add a booking: finds the trip whose dates cover it, adds it as Alex, undo deletes it", async () => {
  const ib = mk();
  ib.results({ scan_id: ib.claim().scan.id, items: [booking(1)] });
  const item = ib.list().pending[0];
  assert.strictEqual(item.mode, "apply");
  seen.length = 0;
  const r = await ib.apply(item.id, "alex@example.com");
  assert.deepStrictEqual([r.status, r.ref, r.message], [200, "88", "Added to Beach week"]);
  assert.deepStrictEqual(seen.map((x) => `${x.method} ${x.url}`), ["GET /api/state", "POST /api/trips/4/bookings"]);
  assert.ok(seen.every((x) => x.email === "alex@example.com"));
  assert.deepStrictEqual([seen[1].body.kind, seen[1].body.confirmation, seen[1].body.starts_at, seen[1].body.cost, seen[1].body.title], ["flight", "QX7P2L", "2027-06-20T09:15", 612.4, "American 1234 DFW to AVL"]);
  assert.match(seen[1].body.notes, /check it against the email/);
  seen.length = 0;
  assert.strictEqual((await ib.unapply(item.id, "alex@example.com")).status, 200);
  assert.deepStrictEqual(seen.map((x) => `${x.method} ${x.url}`), ["DELETE /api/bookings/88"], "the undo was fixed when it was added: no second look at Trips");
  assert.strictEqual(ib.list().pending.length, 1);
});

test("Add a booking: a flight the day before the trip still fits; no trip means nothing is written", async () => {
  const ib = mk();
  ib.results({ scan_id: ib.claim().scan.id, items: [booking(1, { starts_at: "2026-12-18T07:00" }), booking(2, { starts_at: "2027-03-03T10:00", confirmation: "ZZ9ZZ9" })] });
  const [a, b] = ib.list().pending.map((p) => p.id);
  seen.length = 0;
  assert.strictEqual((await ib.apply(a, "d@x")).status, 200);
  assert.strictEqual(seen[1].url, "/api/trips/3/bookings", "Dec 18 is within a day of the Ski trip");
  seen.length = 0;
  const none = await ib.apply(b, "d@x");
  assert.deepStrictEqual([none.status, /No trip covers 2027-03-03/.test(none.error)], [409, true]);
  assert.deepStrictEqual(seen.map((x) => x.method), ["GET"], "only a read happened");
  assert.strictEqual(ib.list().pending.length, 1, "still pending");
  down = true;
  assert.strictEqual((await ib.apply(b, "d@x")).status, 503);
  down = false;
});

test("Add a booking: two trips on the date picks the one that starts nearest", async () => {
  const old = trips;
  trips = [{ id: 7, name: "Long trip", start_on: "2027-06-01", end_on: "2027-07-10" }, { id: 8, name: "Beach week", start_on: "2027-06-19", end_on: "2027-06-27" }];
  const ib = mk();
  ib.results({ scan_id: ib.claim().scan.id, items: [booking(1)] });
  seen.length = 0;
  await ib.apply(ib.list().pending[0].id, "d@x");
  assert.strictEqual(seen[1].url, "/api/trips/8/bookings");
  trips = old;
});

test("Add + new trip: no trip covers the stay, so one is made from it (city, dates), the booking goes on it, and undo deletes the trip", async () => {
  const ib = mk();
  const hotel = { kind: "lodging", title: "Hilton Boston Park Plaza", provider: "Hilton", confirmation: "THS-608352", starts_at: "2027-02-18", ends_at: "2027-02-21", address: "50 Park Plaza, Boston, MA 02116", cost: null };
  ib.results({ scan_id: ib.claim().scan.id, items: [booking(1, hotel), booking(2, { starts_at: "2027-06-21T08:00", confirmation: "BEACH1" })] });
  const [a, b] = ib.list().pending.map((p) => p.id);
  const acts = ib.todayItems("2026-10-25").find((i) => i.id === a).actions;
  assert.deepStrictEqual(acts.map((x) => [x.label, JSON.stringify(x.body)]), [["Add", "{}"], ["Add + new trip", '{"new_trip":true}'], ["Dismiss", "{}"]]);
  seen.length = 0;
  const plain = await ib.apply(a, "alex@example.com");
  assert.deepStrictEqual([plain.status, /Add \+ new trip/.test(plain.error)], [409, true], "plain Add still writes nothing, and points at the new button");
  seen.length = 0;
  const r = await ib.apply(a, "alex@example.com", { new_trip: true });
  assert.deepStrictEqual([r.status, r.ref, r.message], [200, "88", "Added to Boston, Feb 2027"]);
  assert.deepStrictEqual(seen.map((x) => `${x.method} ${x.url}`), ["GET /api/state", "POST /api/trips", "POST /api/trips/51/bookings"]);
  assert.deepStrictEqual([seen[1].body.name, seen[1].body.destination, seen[1].body.start_on, seen[1].body.end_on, seen[1].body.status], ["Boston, Feb 2027", "Boston, MA", "2027-02-18", "2027-02-21", "planning"]);
  assert.ok(seen.every((x) => x.email === "alex@example.com"));
  seen.length = 0;
  assert.strictEqual((await ib.unapply(a, "alex@example.com")).status, 200);
  assert.deepStrictEqual(seen.map((x) => `${x.method} ${x.url}`), ["DELETE /api/trips/51"], "the made trip goes, and its booking with it");
  seen.length = 0;
  await ib.apply(b, "d@x", { new_trip: true });
  assert.deepStrictEqual(seen.map((x) => `${x.method} ${x.url}`), ["GET /api/state", "POST /api/trips/4/bookings"], "a trip that covers it is used; no second trip");
});

test("Add a purchase: makes a House inventory item as Alex; undo deletes it", async () => {
  const ib = mk();
  ib.results({ scan_id: ib.claim().scan.id, items: [purchase(1)] });
  const item = ib.list().pending[0];
  assert.match(item.title, /LG 65 inch OLED TV: \$1299\.99/);
  seen.length = 0;
  const r = await ib.apply(item.id, "alex@example.com");
  assert.deepStrictEqual([r.status, r.ref], [200, "51"]);
  assert.deepStrictEqual([seen[0].method, seen[0].url], ["POST", "/api/items"]);
  assert.deepStrictEqual([seen[0].body.name, seen[0].body.category, seen[0].body.brand, seen[0].body.model, seen[0].body.price, seen[0].body.purchased_on, seen[0].body.vendor], ["LG 65 inch OLED TV", "Electronics", "LG", "OLED65C4PUA", 1299.99, "2026-10-20", "Best Buy"]);
  seen.length = 0;
  await ib.unapply(item.id, "alex@example.com");
  assert.strictEqual(seen[0].method + " " + seen[0].url, "DELETE /api/items/51");
});

test("the same booking or purchase is never suggested twice, even from a different email", () => {
  const ib = mk();
  const first = ib.results({ scan_id: ib.claim().scan.id, items: [booking(1), purchase(1)] });
  assert.strictEqual(first.stored, 2);
  ib.scanNow();
  const again = ib.results({ scan_id: ib.claim().scan.id, items: [booking(9, {}, { subject: "Check-in reminder" }), purchase(9)] });
  assert.strictEqual(again.stored, 0, "same confirmation code / same item and date");
});
