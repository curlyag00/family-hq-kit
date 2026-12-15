/* C.1: Google calendars on Today. A fake Google (token + events) stands in for the real one; the JWT it receives is verified. */
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubcal-"));
const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const keyFile = path.join(tmp, "sa.json");
const calsFile = path.join(tmp, "calendars.json");
const prefsFile = path.join(tmp, "prefs", "calendar-prefs.json");

const CALS = [
  { key: "fam", name: "Family2", id: "fam@x", color: "#8d6748", access: "family", default: true },
  { key: "kid", name: "Zoe", id: "kid@x", color: "#5dade2", access: "family", default: false },
  { key: "cd", name: "Countdown", id: "cd@x", color: "#c9a24b", access: "family", default: false },
  { key: "mom", name: "Sam", id: "mom@x", color: "#ff7eb6", access: "adults", default: false },
  { key: "alex", name: "Alex", id: "alex@x", color: "#111111", access: "private", default: false },
];
fs.writeFileSync(calsFile, JSON.stringify(CALS));

// ---- the fake Google
const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
let events = {};                 // calendar id -> items
let down = false;
const seen = { token: [], events: [] };
const google = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (u.pathname === "/token") {
      seen.token.push(new URLSearchParams(body).get("assertion"));
      return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ access_token: "tok", expires_in: 3600 }));
    }
    const m = u.pathname.match(/^\/calendars\/([^/]+)\/events$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      seen.events.push({ id, auth: req.headers.authorization, q: Object.fromEntries(u.searchParams) });
      if (down) return res.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "backend error" } }));
      return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ items: events[id] || [] }));
    }
    res.writeHead(404).end("{}");
  });
});

let base, hub;
const ALEX = { headers: { "Cf-Access-Authenticated-User-Email": "alex@example.com" } };
const SAM = { headers: { "Cf-Access-Authenticated-User-Email": "sam@example.com" } };
const KID = { headers: { "Cf-Access-Authenticated-User-Email": "zoe@example.com" } };
const put = (url, data, opts = {}) => fetch(base + url, { method: "PUT", headers: { "Content-Type": "application/json", ...(opts.headers || {}) }, body: JSON.stringify(data) });

test.before(async () => {
  await new Promise((r) => google.listen(0, "127.0.0.1", r));
  const g = `http://127.0.0.1:${google.address().port}`;
  fs.writeFileSync(keyFile, JSON.stringify({ client_email: "reader@example.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }), token_uri: `${g}/token` }));
  Object.assign(process.env, { CALENDAR_KEY_FILE: keyFile, CALENDARS_FILE: calsFile, CALENDAR_PREFS_FILE: prefsFile, CALENDAR_API: g,
    HEALTH_FILE: path.join(tmp, "health.json"), MEDIA_FILE: path.join(tmp, "media.json"), INBOX_DIR: path.join(tmp, "inbox"),   // not the live inbox: its suggestions are Today items too
    SUNDAY_DIR: path.join(tmp, "sunday") });   // nor the live Sunday folder (its item is on Alex's Today all week: this failed every Sunday)
  const apps = require("../src/apps");
  apps.length = 0;
  const { app } = require("../src/server");
  hub = app.listen(0);
  await new Promise((r) => hub.once("listening", r));
  base = `http://127.0.0.1:${hub.address().port}`;
});
test.after(() => { hub.close(); google.close(); });

const { createCalendar } = require("../src/calendar");
const viewer = (email, over = {}) => ({ email, private: false, adults: false, ...over });
const unit = (o = {}) => createCalendar({ keyFile, calendarsFile: calsFile, prefsFile: path.join(tmp, `unit-${Math.random()}.json`), api: `http://127.0.0.1:${google.address().port}`, ...o });

test("all-day events: multi-day ones show on each day with 'day n of m', the window clips them, cancelled ones are skipped", async () => {
  const cal = unit();
  events = { "fam@x": [
    { id: "trip", summary: "Ski trip", start: { date: day(-1) }, end: { date: day(3) }, htmlLink: "https://cal/trip" },     // yesterday through the day after tomorrow
    { id: "gone", summary: "Cancelled", status: "cancelled", start: { date: day(0) }, end: { date: day(1) } },
    { id: "far", summary: "Next month", start: { date: day(20) }, end: { date: day(21) } },
    { id: "blank", start: { date: day(0) }, end: { date: day(1) } },
  ] };
  const { items, errors } = await cal.items(viewer("a@b.c"), day(0), day(7));
  assert.deepStrictEqual(errors, []);
  assert.deepStrictEqual(items.filter((i) => i.title.startsWith("Ski")).map((i) => [i.due, i.title]),
    [[day(0), "Ski trip (day 2 of 4)"], [day(1), "Ski trip (day 3 of 4)"], [day(2), "Ski trip (day 4 of 4)"]]);
  assert.ok(!items.some((i) => /Cancelled|Next month/.test(i.title)));
  assert.ok(items.some((i) => i.title === "(no title)" && i.detail === "All day"));
  const t = items.find((i) => i.title.startsWith("Ski"));
  assert.deepStrictEqual([t.app, t.app_name, t.color, t.link, t.external, t.at], ["calendar", "Family2", "#8d6748", "https://cal/trip", true, ""]);
});

test("timed events use Chicago time: a late-evening start stays on its day, a UTC early-morning one belongs to the evening before", async () => {
  const cal = unit();
  const d0 = day(0), d1 = day(1);
  // 23:30 Chicago is 04:30 or 05:30 UTC the next day, depending on daylight saving: build it from the zone, not an offset.
  const at = (iso, h, m) => {
    for (const off of [5, 6]) {
      const d = new Date(Date.parse(`${iso}T00:00:00Z`) + (h + off) * 3600e3 + m * 60e3);
      const local = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Chicago", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
      if (local === `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`) return d.toISOString();
    }
    throw new Error("no offset");
  };
  events = { "fam@x": [
    { id: "late", summary: "Late game", start: { dateTime: at(d0, 19, 30) }, location: "The gym" },
    { id: "am", summary: "Dentist", start: { dateTime: at(d1, 9, 5) } },
  ] };
  const { items } = await cal.items(viewer("a@b.c"), d0, day(7));
  const late = items.find((i) => i.id.includes("late")), am = items.find((i) => i.id.includes("-am-"));
  assert.deepStrictEqual([late.due, late.at, late.detail], [d0, "19:30", "7:30 PM · The gym"]);
  assert.deepStrictEqual([am.due, am.at, am.detail], [d1, "09:05", "9:05 AM"]);
  // a start at 03:00 UTC is the previous evening in Chicago, so it is NOT today's when today's window starts after it
  events = { "fam@x": [{ id: "utc", summary: "Edge", start: { dateTime: `${d1}T03:00:00Z` } }] };
  const w = await unit().items(viewer("a@b.c"), d1, d1);
  assert.deepStrictEqual(w.items, [], "03:00 UTC on d1 is the evening of d0 in Chicago");
});

test("the same event on two chosen calendars is one line naming both", async () => {
  const cal = unit();
  cal.setSelected(viewer("p@x.y"), ["fam@x", "cd@x"]);
  const ev = (id) => ({ id, summary: "Beach week", start: { date: day(2) }, end: { date: day(3) } });
  events = { "fam@x": [ev("a")], "cd@x": [ev("b")] };
  const { items } = await cal.items(viewer("p@x.y"), day(0), day(7));
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].app_name, "Family2, Countdown");
});

test("Google gets a signed JWT for the read-only scope and the access token on every events call", async () => {
  seen.token.length = 0; seen.events.length = 0;
  events = { "fam@x": [] };
  await unit().items(viewer("a@b.c"), day(0), day(7));
  const [h, p, sig] = seen.token[0].split(".");
  const payload = JSON.parse(Buffer.from(p, "base64url"));
  assert.strictEqual(payload.iss, "reader@example.iam.gserviceaccount.com");
  assert.strictEqual(payload.scope, "https://www.googleapis.com/auth/calendar.readonly");
  assert.ok(crypto.verify("RSA-SHA256", Buffer.from(`${h}.${p}`), publicKey, Buffer.from(sig, "base64url")), "signed with the service account's key");
  assert.strictEqual(seen.events[0].auth, "Bearer tok");
  assert.strictEqual(seen.events[0].q.singleEvents, "true");
});

test("cache: fresh for 10 minutes, refetched after, and a Google outage serves the stale copy instead of an empty Today", async () => {
  let t = Date.now();
  const cal = unit({ now: () => t });
  events = { "fam@x": [{ id: "e1", summary: "One", start: { date: day(1) }, end: { date: day(2) } }] };
  seen.events.length = 0;
  await cal.items(viewer("a@b.c"), day(0), day(7));
  await cal.items(viewer("a@b.c"), day(0), day(7));
  assert.strictEqual(seen.events.length, 1, "second call came from the cache");
  t += 11 * 60e3;
  events = { "fam@x": [{ id: "e2", summary: "Two", start: { date: day(1) }, end: { date: day(2) } }] };
  assert.deepStrictEqual((await cal.items(viewer("a@b.c"), day(0), day(7))).items.map((i) => i.title), ["Two"]);
  down = true;
  t += 11 * 60e3;
  const stale = await cal.items(viewer("a@b.c"), day(0), day(7));
  assert.deepStrictEqual([stale.items.map((i) => i.title), stale.errors], [["Two"], []], "stale copy, no error shown");
  t += 7 * 3600e3;
  const gone = await cal.items(viewer("a@b.c"), day(0), day(7));
  assert.deepStrictEqual(gone.items, []);
  assert.match(gone.errors[0].error, /Google Calendar/);
  assert.strictEqual(gone.errors[0].name, "Family2 calendar");
  down = false;
});

test("choices: default is Family2; a person's own pick is kept by email; calendars they may not see are refused and never read", async () => {
  const cal = unit();
  assert.deepStrictEqual(cal.selectedIds(viewer("new@x.y")), ["fam@x"]);
  const kid = viewer("kid@x.y");
  assert.deepStrictEqual(cal.picker(kid).calendars.map((c) => c.name), ["Family2", "Zoe", "Countdown"], "no adults or private calendars for a kid");
  assert.throws(() => cal.setSelected(kid, ["mom@x"]), /not available/);
  assert.throws(() => cal.setSelected(kid, "fam@x"), /Pick from the list/);
  assert.throws(() => cal.setSelected(viewer(null), ["fam@x"]), /Sign in/);
  cal.setSelected(viewer("Kid@X.Y".toLowerCase()), ["kid@x", "kid@x"]);
  assert.deepStrictEqual(cal.selectedIds(kid), ["kid@x"]);
  assert.deepStrictEqual(cal.selectedIds(viewer("other@x.y")), ["fam@x"], "someone else is unaffected");
  const adult = viewer("sam@example.com", { adults: true });
  assert.deepStrictEqual(cal.picker(adult).calendars.map((c) => c.name), ["Family2", "Zoe", "Countdown", "Sam"]);
  const alex = viewer("alex@example.com", { adults: true, private: true });
  assert.strictEqual(cal.picker(alex).calendars.length, 5);
  // a hand-edited prefs file naming a calendar the person may not see is ignored
  const file = path.join(tmp, "hand.json");
  fs.writeFileSync(file, JSON.stringify({ "kid@x.y": ["alex@x", "kid@x"] }));
  assert.deepStrictEqual(createCalendar({ keyFile, calendarsFile: calsFile, prefsFile: file }).selectedIds(kid), ["kid@x"]);
  // an empty choice is allowed: show no calendar events
  cal.setSelected(kid, []);
  assert.deepStrictEqual(cal.selectedIds(kid), []);
  seen.events.length = 0;
  assert.deepStrictEqual((await cal.items(kid, day(0), day(7))).items, []);
  assert.strictEqual(seen.events.length, 0, "unselected calendars are not even fetched");
});

test("not set up yet (no key file): the picker is hidden and Today is simply quiet, not an error", async () => {
  const cal = createCalendar({ keyFile: path.join(tmp, "missing.json"), calendarsFile: calsFile, prefsFile: path.join(tmp, "x.json") });
  assert.strictEqual(cal.picker(viewer("a@b.c")).configured, false);
  assert.deepStrictEqual(await cal.items(viewer("a@b.c"), day(0), day(7)), { items: [], errors: [] });
});

test("hub: the picker endpoints, per person", async () => {
  const me = await (await fetch(`${base}/_hub/calendars`, ALEX)).json();
  assert.deepStrictEqual([me.configured, me.can_save, me.calendars.length], [true, true, 5]);
  const anon = await (await fetch(`${base}/_hub/calendars`)).json();
  assert.deepStrictEqual([anon.can_save, anon.calendars.map((c) => c.name)], [false, ["Family2", "Zoe", "Countdown"]]);
  assert.strictEqual((await put("/_hub/calendars", { selected: ["fam@x"] })).status, 401, "no Access email, no saving");
  assert.strictEqual((await put("/_hub/calendars", { selected: ["mom@x"] }, KID)).status, 400);
  assert.strictEqual((await put("/_hub/calendars", { selected: "x" }, KID)).status, 400);
  assert.strictEqual((await put("/_hub/calendars", { selected: ["fam@x"] }, { headers: { ...KID.headers, Origin: "https://evil.example" } })).status, 403);
  const ok = await put("/_hub/calendars", { selected: ["kid@x", "cd@x"] }, KID);
  assert.strictEqual(ok.status, 200);
  assert.deepStrictEqual((await ok.json()).calendars.filter((c) => c.selected).map((c) => c.name), ["Zoe", "Countdown"]);
  assert.deepStrictEqual((await (await fetch(`${base}/_hub/calendars`, KID)).json()).calendars.filter((c) => c.selected).map((c) => c.id), ["kid@x", "cd@x"]);
  assert.ok(JSON.parse(fs.readFileSync(prefsFile, "utf8"))["zoe@example.com"], "saved under the Access email");
  assert.strictEqual((await put("/_hub/calendars", { selected: ["fam@x"] }, { headers: { ...ALEX.headers, Origin: base } })).status, 200, "same-origin is fine");
});

test("hub Today: each person's calendars, grouped by day, all-day first then by time, others' choices and private calendars stay out", async () => {
  const d0 = day(0);
  const t = (iso, h) => `${iso}T${String(h + 6).padStart(2, "0")}:00:00Z`;       // roughly h o'clock Chicago (CST); only the ORDER matters here
  events = {
    "fam@x": [{ id: "dinner", summary: "Dinner out", start: { dateTime: t(d0, 18) } }, { id: "all", summary: "Spirit day", start: { date: d0 }, end: { date: day(1) } }],
    "kid@x": [{ id: "prac", summary: "Practice", start: { dateTime: t(d0, 8) } }, { id: "next", summary: "Recital", start: { date: day(3) }, end: { date: day(4) } }],
    "alex@x": [{ id: "secret", summary: "Alex only thing", start: { date: d0 }, end: { date: day(1) } }],
    "mom@x": [{ id: "mine", summary: "Sam's thing", start: { date: d0 }, end: { date: day(1) } }],
  };
  await put("/_hub/calendars", { selected: ["fam@x", "kid@x", "mom@x", "alex@x"] }, ALEX);       // Alex may have all four
  const alex = await (await fetch(`${base}/_hub/today`, ALEX)).json();
  const titles = (g) => g.map((i) => i.title);
  assert.deepStrictEqual(titles(alex.today), ["Alex only thing", "Sam's thing", "Spirit day", "Practice", "Dinner out"], "all-day first (by title), then 8 AM, then 6 PM");
  assert.deepStrictEqual(titles(alex.week), ["Recital"]);
  const practice = alex.today.find((i) => i.title === "Practice");
  assert.deepStrictEqual([practice.app_name, practice.color, practice.external, practice.id.startsWith("calendar-")], ["Zoe", "#5dade2", true, true]);
  // Sam has no choice saved: Family2 only
  const sam = await (await fetch(`${base}/_hub/today`, SAM)).json();
  assert.deepStrictEqual(titles(sam.today), ["Spirit day", "Dinner out"]);
  // a kid who somehow has an adults/private calendar in their prefs file sees none of it
  const file = JSON.parse(fs.readFileSync(prefsFile, "utf8"));
  file["zoe@example.com"] = ["mom@x", "alex@x", "kid@x"];
  fs.writeFileSync(prefsFile, JSON.stringify(file));
  const kid = await (await fetch(`${base}/_hub/today`, KID)).json();
  assert.deepStrictEqual(titles(kid.today), ["Practice"]);
  assert.ok(!JSON.stringify(kid).includes("Alex only") && !JSON.stringify(kid).includes("Sam's"));
});

test("hub Today: Google being down is listed like an unreachable app and nothing else breaks", async () => {
  await put("/_hub/calendars", { selected: ["cd@x"] }, SAM);                        // a calendar nobody has fetched yet, so no cache to fall back on
  down = true;
  const r = await (await fetch(`${base}/_hub/today`, SAM)).json();
  down = false;
  assert.deepStrictEqual(r.errors.map((e) => e.name), ["Countdown calendar"]);
  assert.deepStrictEqual([r.overdue, r.today, r.week], [[], [], []]);
});
