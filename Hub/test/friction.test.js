// The friction lab, step 1 (2026-12-13): the hub keeps the SHAPE of use, never content. Schema, caps, no content fields, prune,
// each person sees only their own page, Alex sees counts only, Grammy through the relay door; shared/usage.js stays Chrome 56 safe.
process.env.HUB_PUSH = "off";
const fs = require("fs");
const os = require("os");
const path = require("path");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "friction-"));
process.env.PUSH_DATA_DIR = tmp;
process.env.FRICTION_DIR = path.join(tmp, "friction");
process.env.CALENDAR_KEY_FILE = path.join(tmp, "no-key.json");
process.env.PEOPLE_FILE = path.join(tmp, "people.json");
const DAD = "dad@example.com", MOM = "mom@example.com", KID = "kid@example.com", BRO = "bro@example.com";
fs.writeFileSync(process.env.PEOPLE_FILE, JSON.stringify({ people: [
  { email: DAD, name: "Dad", level: "private" }, { email: MOM, name: "Mom", level: "adult" }, { email: KID, name: "Kid", level: "kid" }],
  extended: [{ email: BRO, name: "Bro" }] }));
const test = require("node:test");
const assert = require("node:assert");
const F = require("../src/friction");
const U = require("../../shared/usage.js");
const { app, pushes } = require("../src/server");

const fresh = (o = {}) => F.createFriction({ dir: fs.mkdtempSync(path.join(os.tmpdir(), "fr-")), ...o });
const SECRET = "my secret note to Grandma 555-1234";

test("the schema: every kind is accepted with its own fields only", () => {
  const ok = [
    { type: "view", app: "games", page: "blackjack#table", ms: 4200 },
    { type: "form", app: "todo", page: "", form: "add-task" },
    { type: "search0", app: "recipes", page: "#search" },
    { type: "deadtap", app: "house", page: "#tasks", sel: "div.card > span.sub" },
    { type: "slow", app: "trips", page: "", ms: 4100 },
    { type: "error", app: "hub", page: "", msg: "x is not defined", src: "/_shared/nav.js", line: 12 },
  ];
  for (const e of ok) assert.deepEqual(F.clean(e), e, e.type);
});

test("no content field is accepted: any extra field refuses the whole event", () => {
  for (const extra of ["text", "value", "q", "query", "words", "title", "url", "name", "email", "body"]) {
    assert.equal(F.clean({ type: "search0", app: "recipes", [extra]: SECRET }), null, extra);
    assert.equal(F.clean({ type: "view", app: "games", ms: 10, [extra]: SECRET }), null, extra);
  }
  // free text cannot hide in the allowed strings either
  assert.equal(F.clean({ type: "view", app: "games", page: SECRET, ms: 5 }), null, "page is code words only");
  assert.equal(F.clean({ type: "deadtap", app: "games", sel: SECRET }), null, "sel is a tag.class path only");
  assert.equal(F.clean({ type: "form", app: "todo", form: SECRET }), null);
  assert.equal(F.clean({ type: "view", app: "Not An App!", ms: 5 }), null);
  assert.equal(F.clean({ type: "typing", app: "games" }), null, "unknown kind");
  assert.equal(F.clean({ type: "view", app: "games", ms: -1 }), null);
  assert.equal(F.clean({ type: "slow", app: "games", ms: 1200 }), null, "under 3 s is not slow");
  assert.equal(F.clean(["view"]), null);
});

test("an error message is trimmed and scrubbed before it is kept", () => {
  const e = F.clean({ type: "error", app: "hub", msg: `Cannot read "${SECRET}" from https://x.example/a?q=secret by ann@example.com id 123456 ` + "y".repeat(300), src: "/a.js", line: 1 });
  assert.ok(e.msg.length <= 120);
  assert.ok(!e.msg.includes("Grandma") && !e.msg.includes("q=secret") && !e.msg.includes("ann@") && !e.msg.includes("123456"), e.msg);
  assert.equal(U.scrub(`bad 'x y' at http://a/b?c=1`), F.scrubMessage(`bad 'x y' at http://a/b?c=1`), "the page and the hub scrub alike");
});

test("caps: 40 events a post, 120 posts in 10 minutes, 3000 events a person a day", () => {
  const c = { t: Date.parse("2026-12-14T15:00:00Z") };
  const fr = fresh({ now: () => c.t });
  const ev = (n) => Array.from({ length: n }, () => ({ type: "view", app: "games", ms: 1000 }));
  assert.equal(fr.accept(DAD, "phone", { e: ev(41) }).status, 413);
  assert.equal(fr.accept(DAD, "phone", { nope: 1 }).status, 400);
  assert.equal(fr.accept("", "phone", { e: ev(1) }).status, 401);
  for (let i = 0; i < 120; i++) assert.equal(fr.accept(DAD, "phone", { e: ev(1) }).status, 200);
  assert.equal(fr.accept(DAD, "phone", { e: ev(1) }).status, 429, "the 121st post in 10 minutes");
  assert.equal(fr.accept(MOM, "phone", { e: ev(1) }).status, 200, "another person is not slowed");
  c.t += 11 * 60000;
  assert.equal(fr.accept(DAD, "phone", { e: ev(1) }).status, 200, "10 minutes later");
  // day cap
  const fr2 = fresh({ now: () => c.t });
  let stored = 0;
  for (let i = 0; i < 80; i++) { c.t += 10000; stored += fr2.accept(KID, "tablet", { e: ev(40) }).stored || 0; }
  assert.equal(stored, F.MAX_EVENTS_PER_DAY);
  assert.equal(fr2.read({ person: KID }).length, F.MAX_EVENTS_PER_DAY);
});

test("stored with person and device class; bad events are counted as refused, good ones kept", () => {
  const fr = fresh();
  const r = fr.accept(KID, "tv", { e: [{ type: "view", app: "games", ms: 900 }, { type: "view", app: "games", text: SECRET }] });
  assert.deepEqual([r.stored, r.refused], [1, 1]);
  const [e] = fr.read({});
  assert.equal(e.p, KID); assert.equal(e.d, "tv"); assert.equal(e.type, "view");
  assert.equal(fr.accept(KID, "fridge", { e: [{ type: "search0", app: "games" }] }).stored, 1);
  assert.equal(fr.read({}).pop().d, "desktop", "an unknown device class is stored as desktop");
  const all = fs.readdirSync(fr.dir).map((f) => fs.readFileSync(path.join(fr.dir, f), "utf8")).join("");
  assert.ok(!all.includes("Grandma"));
});

test("device class from the User-Agent (never stored itself)", () => {
  assert.equal(F.deviceClass("Mozilla/5.0 (SMART-TV; Linux; Tizen 4.0) AppleWebKit/538.1 SamsungBrowser/2.1 Chrome/56.0 TV Safari/538.1"), "tv");
  assert.equal(F.deviceClass("Mozilla/5.0 (iPad; CPU OS 12_5 like Mac OS X) Mobile/15E148"), "tablet");
  assert.equal(F.deviceClass("Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 Chrome/131 Safari/537.36"), "tablet");
  assert.equal(F.deviceClass("Mozilla/5.0 (Linux; Android 15; Pixel 10 Pro) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36"), "phone");
  assert.equal(F.deviceClass("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Mobile/15E148"), "phone");
  assert.equal(F.deviceClass("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131 Safari/537.36"), "desktop");
});

test("prune deletes day files older than 90 days and keeps the rest", () => {
  const c = { t: Date.parse("2026-12-14T18:00:00Z") };
  const fr = fresh({ now: () => c.t });
  for (const d of ["2026-09-01", "2026-09-14", "2026-09-15", "2026-12-13"]) fs.writeFileSync(path.join(fr.dir, `${d}.jsonl`), "{}\n");
  fs.writeFileSync(path.join(fr.dir, "notes.txt"), "keep");
  assert.equal(fr.prune(), 2);
  assert.deepEqual(fs.readdirSync(fr.dir).sort(), ["2026-09-15.jsonl", "2026-12-13.jsonl", "notes.txt"]);
});

// ---- through the hub
let srv, base;
test.before(async () => { srv = app.listen(0, "127.0.0.1"); await new Promise((r) => srv.once("listening", r)); base = `http://127.0.0.1:${srv.address().port}`; });
test.after(() => { srv.close(); });
const post = (who, body, h = {}) => fetch(`${base}/_hub/usage`, { method: "POST", headers: { "Content-Type": "text/plain", ...(who ? { "Cf-Access-Authenticated-User-Email": who } : {}), "User-Agent": "Mozilla/5.0 (iPhone) Mobile/1", ...h }, body: typeof body === "string" ? body : JSON.stringify(body) });
const get = (who, p) => fetch(`${base}${p}`, { headers: who ? { "Cf-Access-Authenticated-User-Email": who } : {} });

test("POST /_hub/usage: a beacon (text/plain) from a family member is stored; others are refused", async () => {
  let r = await post(KID, { e: [{ type: "view", app: "games", page: "blackjack", ms: 3000 }, { type: "deadtap", app: "games", sel: "div.felt" }] });
  assert.equal(r.status, 200); assert.deepEqual(await r.json(), { stored: 2, refused: 0 });
  r = await post(BRO, { e: [{ type: "view", app: "familytree", ms: 2000 }] });
  assert.equal(r.status, 200, "the extended family is recorded too");
  assert.equal((await post(null, { e: [{ type: "view", app: "games", ms: 1 }] })).status, 401, "no sign-in, nothing kept");
  assert.equal((await post("stranger@example.com", { e: [{ type: "view", app: "games", ms: 1 }] })).status, 401);
  assert.equal((await post(KID, { e: [] }, { Origin: "https://evil.example" })).status, 403);
  assert.equal((await post(KID, "not json")).status, 400);
  assert.equal((await post(KID, JSON.stringify({ e: [{ type: "view", app: "games", ms: 1, pad: "x".repeat(9000) }] }))).status, 413, "size cap");
});

test("typed text sent to the door never reaches the store", async () => {
  const r = await post(MOM, { e: [{ type: "form", app: "todo", form: "add", value: SECRET }, { type: "search0", app: "recipes", q: SECRET }, { type: "view", app: "todo", page: SECRET, ms: 5 }] });
  assert.deepEqual(await r.json(), { stored: 0, refused: 3 });
  const dir = process.env.FRICTION_DIR;
  const all = fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), "utf8")).join("");
  assert.ok(all.length > 0 && !all.includes("Grandma") && !all.includes("555"));
});

test("each person sees only their own page; Alex sees counts only, by name", async () => {
  await post(DAD, { e: [{ type: "slow", app: "trips", ms: 5200 }] });
  let r = await get(KID, "/_hub/usage/mine");
  let m = await r.json();
  assert.equal(m.name, "Kid");
  assert.ok(m.total >= 2 && m.latest.every((e) => !("p" in e)));
  assert.ok(m.apps.every((a) => a.app === "games"), "only the kid's own events");
  assert.equal(m.kinds.slow, undefined, "not Dad's slow load");
  assert.equal((await get(null, "/_hub/usage/mine")).status, 401);
  assert.equal((await get(KID, "/_hub/usage/counts")).status, 403, "Tech is Alex's");
  assert.equal((await get(MOM, "/_hub/usage/counts")).status, 403);
  r = await get(DAD, "/_hub/usage/counts");
  assert.equal(r.status, 200);
  const c = await r.json();
  const text = JSON.stringify(c);
  assert.ok(c.people.some((p) => p.name === "Kid") && c.people.some((p) => p.name === "Bro"));
  assert.ok(!text.includes("@") && !text.includes("blackjack") && !text.includes("div.felt"), "counts only: no emails, pages or selectors");
});

test("Grammy through the relay door: token, no Cloudflare, only 'grammy'", async () => {
  const relay = (body, h = {}) => fetch(`${base}/_hub/usage/relay`, { method: "POST", headers: { "Content-Type": "text/plain", ...h }, body: JSON.stringify(body) });
  const ev = [{ type: "view", app: "kiosk", page: "kiosk", ms: 60000 }];
  assert.equal((await relay({ who: "grammy", e: ev })).status, 401, "no token");
  assert.equal((await relay({ who: "grammy", e: ev }, { "X-Push-Token": pushes.callerToken(), "Cf-Ray": "abc" })).status, 401, "through Cloudflare");
  assert.equal((await relay({ who: DAD, e: ev }, { "X-Push-Token": pushes.callerToken() })).status, 400, "cannot speak for anyone else");
  const r = await relay({ who: "grammy", ua: "Mozilla/5.0 (iPhone) Mobile/15", e: ev }, { "X-Push-Token": pushes.callerToken() });
  assert.equal(r.status, 200);
  const c = await (await get(DAD, "/_hub/usage/counts")).json();
  const g = c.people.find((p) => p.name === "Grammy");
  assert.ok(g && g.devices.phone === 1);
});

// ---- the browser script
test("shared/usage.js: pure helpers keep names and text out", () => {
  assert.equal(U.pageOf("/familytree/person/42", "#/person/Ann%20Smith", "familytree"), "person/:x#person");
  assert.equal(U.pageOf("/", "#arrange", "hub"), "#arrange");
  assert.equal(U.pageOf("/kiosk/games/AbC123xyz/", "", null), "kiosk/games/:x");
  assert.equal(U.pageOf("/todo/", "#list=Groceries for Mom", "todo"), "#list", "only the tab word before = / ? &");
  assert.equal(U.pageOf("/todo/", "#Groceries for Mom", "todo"), "#:x");
  const el = { nodeType: 1, tagName: "SPAN", className: "sub item-42", textContent: SECRET, parentElement: { nodeType: 1, tagName: "DIV", className: "card", parentElement: { nodeType: 1, tagName: "BODY" } } };
  assert.equal(U.selPath(el), "div.card > span.sub.item-n");
  assert.equal(U.formName({ getAttribute: (k) => (k === "id" ? "add-task-12" : null) }), "add-task-n");
  assert.equal(U.emptyResult([]), true);
  assert.equal(U.emptyResult({ results: [], groups: [] }), true);
  assert.equal(U.emptyResult({ results: [{ a: 1 }] }), false);
  assert.equal(U.emptyResult({ ok: true }), false, "no lists = not a search answer we understand");
  assert.ok(F.clean({ type: "deadtap", app: "games", page: U.pageOf("/games/x/42", "#y", "games"), sel: U.selPath(el) }), "what the page makes, the hub accepts");
});

// Same pattern check as Games' tv-old-browser and Tracks' live-page tests: not a parser, it catches the usual suspects.
const RULES = [
  [/\{\s*\.\.\.[A-Za-z_$]/, "object spread (Chrome 60)"], [/catch\s*\{/, "catch without (e) (Chrome 66)"], [/\?\.[A-Za-z_$[(]/, "optional chaining (Chrome 80)"],
  [/\?\?/, "?? (Chrome 80)"], [/\|\|=|&&=/, "logical assignment (Chrome 85)"], [/,\s*\)/, "trailing comma before ) (Chrome 58)"],
  [/\(\?<[A-Za-z=!]/, "regex lookbehind / named group"], [/for\s+await|async\s*\*/, "async iteration (Chrome 63)"],
  [/\.finally\(|\.padStart\(|\.padEnd\(|\.flat\(|\.flatMap\(|\.trimStart\(|\.trimEnd\(|\.replaceAll\(|allSettled|structuredClone|Object\.hasOwn\(|\.at\(-?\d|\.includes\(/, "a built-in newer than Chrome 56 / old Safari"],
  [/\d_\d{3}/, "numeric separator"], [/=>/, "arrow function (kept to plain functions: old iPad Safari)"], [/\b(let|const|class|async|await)\s/, "ES2015+ keyword (kept ES5)"], [/`/, "template literal (kept ES5)"],
];
test("shared/usage.js is plain ES5: it parses on the Samsung TV (Chrome 56) and old iPad Safari", () => {
  const file = path.join(__dirname, "..", "..", "shared", "usage.js");
  const src = fs.readFileSync(file, "utf8");
  const bad = [];
  src.split(/\r?\n/).forEach((l, i) => {
    const code = l.replace(/^\s*(\/\/|\*|\/\*).*$/, "").replace(/\s\/\/\s.*$/, "").replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/\/(?:[^/\\\n]|\\.)+\/[gimy]*/g, "/re/");
    for (const [re, why] of RULES) if (re.test(code)) bad.push(`usage.js:${i + 1} ${why}\n    ${l.trim().slice(0, 140)}`);
  });
  assert.deepStrictEqual(bad, [], "\n" + bad.join("\n"));
  assert.doesNotThrow(() => new Function(src), "parses");
  const nav = fs.readFileSync(path.join(__dirname, "..", "..", "shared", "nav.js"), "utf8");
  assert.ok(nav.includes('new URL("usage.js", me)'), "nav.js loads it from the same _shared/");
});
