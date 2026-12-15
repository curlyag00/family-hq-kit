/* "Add photos" (/share/, 2026-12-03): photos shared from the Family HQ Android app (build 10) go to a trip, a House task or a vehicle through
   each app's own photo route. The page's plain decisions are in public/share/share-core.js; this file tests them and that the hub serves the page. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const C = require("../public/share/share-core.js");

test("only the Android app's #photo=<32 hex> token is accepted", () => {
  assert.strictEqual(C.tokenFrom("#photo=0123456789abcdef0123456789abcdef"), "0123456789abcdef0123456789abcdef");
  for (const h of ["", "#photo=", "#photo=XYZ", "#photo=0123456789abcdef0123456789abcde", "#photo=0123456789abcdef0123456789abcdef0", "#x=0123456789abcdef0123456789abcdef", null])
    assert.strictEqual(C.tokenFrom(h), null, String(h));
});

test("trips: on now and coming up first (soonest first), then dateless, then past ones latest first", () => {
  const trips = [
    { id: 1, name: "Old beach", start_on: "2026-06-01", end_on: "2026-06-07" },
    { id: 2, name: "Ski", start_on: "2027-01-10", end_on: "2027-01-15", destination: "Utah" },
    { id: 3, name: "Someday Japan" },
    { id: 4, name: "Now", start_on: "2026-12-01", end_on: "2026-12-05" },
    { id: 5, name: "Spring", start_on: "2026-03-01", end_on: "2026-03-03" },
  ];
  const c = C.tripChoices(trips, "2026-12-03");
  assert.deepStrictEqual(c.map((t) => t.id), [4, 2, 3, 1, 5]);
  assert.strictEqual(c[1].sub, "Utah · 2027-01-10 to 2027-01-15");
  assert.strictEqual(c[3].past, true);
  assert.strictEqual(c[0].past, false);
  assert.strictEqual(C.tripChoices(Array.from({ length: 50 }, (_, i) => ({ id: i + 1, name: "t" + i })), "2026-12-03").length, 30);
});

test("House tasks: active only, every typed word must match the title or the thing", () => {
  const tasks = [
    { id: 1, title: "Change furnace filter", item_name: "Furnace", active: 1, last_done: "2026-09-01" },
    { id: 2, title: "Clean gutters", active: 1 },
    { id: 3, title: "Change fridge filter", item_name: "Fridge", active: 0 },
  ];
  assert.deepStrictEqual(C.taskChoices(tasks, "").map((t) => t.id), [1, 2]);
  assert.deepStrictEqual(C.taskChoices(tasks, "FILTER furn").map((t) => t.id), [1]);
  assert.deepStrictEqual(C.taskChoices(tasks, "fridge").map((t) => t.id), []);
  assert.strictEqual(C.taskChoices(tasks, "gutter")[0].sub, "never logged");
  assert.strictEqual(C.taskChoices(tasks, "furnace")[0].sub, "Furnace · last done 2026-09-01");
});

test("the last time a task was done ignores skipped / estimate entries", () => {
  assert.strictEqual(C.lastDone([]), null);
  assert.strictEqual(C.lastDone([{ id: 9, done_on: "2026-12-01", kind: "skipped" }]), null);
  assert.deepStrictEqual(C.lastDone([
    { id: 4, done_on: "2026-10-01", kind: "done", photos: [{}] },
    { id: 9, done_on: "2026-12-01", kind: "skipped" },
    { id: 7, done_on: "2026-11-01", kind: "done", photos: [{}, {}] },
    { id: 6, done_on: "2026-11-01" },
  ]), { id: 7, done_on: "2026-11-01", photos: 2 });
});

test("service records newest first, at most 12", () => {
  const s = Array.from({ length: 15 }, (_, i) => ({ id: i + 1, title: "Oil " + i, date: `2026-${String((i % 12) + 1).padStart(2, "0")}-01`, shop: i === 11 ? "Jiffy" : "" }));
  const c = C.serviceChoices(s);
  assert.strictEqual(c.length, 12);
  assert.strictEqual(c[0].id, 12);
  assert.strictEqual(c[0].sub, "2026-12-01 · Jiffy");
});

test("room: never more than allowed, never below 0", () => {
  assert.strictEqual(C.room(0, 10, 3), 3);
  assert.strictEqual(C.room(8, 10, 3), 2);
  assert.strictEqual(C.room(10, 10, 3), 0);
  assert.strictEqual(C.room(12, 10, 3), 0);
  assert.strictEqual(C.room(undefined, 1, 4), 1);
});

test("every destination uploads through its own app's photo route under the hub, with the file name encoded", () => {
  assert.strictEqual(C.DEST.trip.upload(7, "a b.jpg"), "/trips/api/photos?trip_id=7&filename=a%20b.jpg");
  assert.strictEqual(C.DEST.done.upload(3, "x.jpg"), "/house/api/completion-photos?completion_id=3&filename=x.jpg");
  assert.strictEqual(C.DEST.cover.upload(2, "x.jpg"), "/vehicles/api/covers?vehicle_id=2&filename=x.jpg");
  assert.strictEqual(C.DEST.service.upload(5, "&.jpg"), "/vehicles/api/files?service_id=5&filename=%26.jpg");
  assert.strictEqual(C.DEST.trip.open(7), "/trips/#trip/7");
  assert.strictEqual(C.DEST.service.open(5, 2), "/vehicles/#service/2");
  assert.strictEqual(C.DEST.cover.open(2), "/vehicles/#now/2");
});

test("the result line", () => {
  assert.strictEqual(C.doneText(1, 0, "Ski"), "1 photo added to Ski.");
  assert.strictEqual(C.doneText(3, 1, "Ski"), "3 photos added to Ski (1 didn't upload).");
  assert.strictEqual(C.doneText(0, 2, "Ski"), "The photo didn't upload.");
});

test("the hub serves /share/ and its scripts to a signed-in viewer", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubshare-"));
  process.env.HEALTH_FILE = path.join(tmp, "health.json");
  process.env.MEDIA_FILE = path.join(tmp, "media.json");
  process.env.CALENDAR_KEY_FILE = path.join(tmp, "no-key.json");
  process.env.INBOX_DIR = path.join(tmp, "inbox");
  const { app } = require("../src/server");
  const hub = app.listen(0);
  await new Promise((r) => hub.once("listening", r));
  const base = `http://127.0.0.1:${hub.address().port}`;
  try {
    const KID = { "Cf-Access-Authenticated-User-Email": "kid@example.com" };
    const page = await fetch(`${base}/share/`, { headers: KID });
    assert.strictEqual(page.status, 200);
    const html = await page.text();
    for (const s of ["/share/share-core.js", "/share/share.js", "/_shared/photos.js", "/_shared/upload.js"]) assert.ok(html.includes(s), s);
    for (const s of ["/share/share-core.js", "/share/share.js"]) {
      const r = await fetch(base + s, { headers: KID });
      assert.strictEqual(r.status, 200, s);
      assert.match(r.headers.get("cache-control") || "", /no-cache/);
    }
    // the page script must at least parse
    new Function(fs.readFileSync(path.join(__dirname, "..", "public", "share", "share.js"), "utf8"));
  } finally { hub.close(); }
});

// Trips opened to the household (2026-12-09): the page offers a destination whose list answers 200 through the proxy, and the hub's
// own gate now lets a kid through to /trips/ while the extended family is still kept out (Trips' own /api gate is tested in Trips).
test("Trips is offered to a kid: the hub lets a kid through to Trips, never the extended family", { skip: "the kit carries only the sample apps" }, () => {
  const { canSee } = require("../src/access");
  const trips = require("../src/apps").find((a) => a.key === "trips");
  assert.ok(trips, "Trips is in the registry");
  assert.ok(!trips.private && !trips.adults, "Trips is open to the household");
  assert.strictEqual(canSee(trips, { email: "kid@x", name: "Kid", private: false, adults: false }), true);
  assert.strictEqual(canSee(trips, { email: "bro@x", name: "Theo", private: false, adults: false, extended: true }), false);
  assert.ok(fs.readFileSync(path.join(__dirname, "..", "public", "share", "share.js"), "utf8").includes('getJson("/trips/api/state")'));
});
