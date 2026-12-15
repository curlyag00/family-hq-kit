/* The time capsule (src/capsule.js, 2026-12-11). drand is never reached: sealing is offline by design, and opening runs against a
   fixture chain (our own BLS key signs each round the way drand quicknet does), with the clock moved by node:test's Date mock.
   Checks: seal + open round trip, ciphertext only at rest (file, logs, a bad request), a kid sees only their own capsule,
   birth dates are parents only, the writing window, opening on the 18th birthday, the snapshot from fixture apps, the pushes. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const express = require("express");
// For the last test, which boots the real hub: its files go to a temp folder (set before anything loads access/people).
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubcapsule-"));
process.env.HEALTH_FILE = path.join(tmp, "health.json");
process.env.MEDIA_FILE = path.join(tmp, "media.json");
process.env.CALENDAR_KEY_FILE = path.join(tmp, "no-key.json");
process.env.INBOX_DIR = path.join(tmp, "inbox");
process.env.CAPSULE_FILE = path.join(tmp, "capsule.json");
process.env.PEOPLE_FILE = path.join(tmp, "people.json");
fs.writeFileSync(process.env.PEOPLE_FILE, JSON.stringify({
  people: [{ email: "alex@x.example", name: "Alex", level: "private" }, { email: "kid@x.example", name: "Kid", level: "kid" }],
  extended: [{ email: "bro@y.example", name: "Theo" }],
}));
const { bls12_381: bls } = require("@noble/curves/bls12-381");
const { sha256 } = require("@noble/hashes/sha256");
const { defaultChainInfo, Buffer } = require("tlock-js");

const C = require("../src/capsule");
const yearReview = require("../src/year");
const { canSee } = require("../src/access");

// ---- a fixture drand chain: quicknet's scheme and timing, our own key
const sk = bls.utils.randomPrivateKey();
const pk = Buffer.from(bls.getPublicKeyForShortSignatures(sk)).toString("hex");
const info = { ...defaultChainInfo, public_key: pk, hash: "f".repeat(64) };
const msgOf = (round) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(round)); return sha256(b); };
const asked = [];
const client = {
  options: { disableBeaconVerification: false, noCache: false, chainVerificationParams: { chainHash: info.hash, publicKey: pk } },
  chain: () => ({ baseUrl: "fixture", info: async () => info }),
  get: async (round) => {
    asked.push(round);
    const sig = Buffer.from(bls.signShortSignature(msgOf(round), sk)).toString("hex");
    return { round, randomness: Buffer.from(sha256(Buffer.from(sig, "hex"))).toString("hex"), signature: sig };
  },
  latest: async () => { throw new Error("not used"); },
};

// ---- the household
const PEOPLE = [
  { email: "alex@x.example", name: "Alex", private: true, adult: true, kid: false },
  { email: "mom@x.example", name: "Sam", private: false, adult: true, kid: false },
  { email: "ava@x.example", name: "Ava", private: false, adult: false, kid: true },
  { email: "ben@x.example", name: "Ben", private: false, adult: false, kid: true },
];
const people = { people: () => PEOPLE, find: (e) => PEOPLE.find((p) => p.email === e) || null };
const V = {
  alex: { email: "alex@x.example", name: "Alex", private: true, adults: true },
  mom: { email: "mom@x.example", name: "Sam", private: false, adults: true },
  ava: { email: "ava@x.example", name: "Ava", private: false, adults: false },
  ben: { email: "ben@x.example", name: "Ben", private: false, adults: false },
  bro: { email: "bro@y.example", name: "Theo", private: false, adults: false, extended: true },
};
const AVA = C.kidId("ava@x.example"), BEN = C.kidId("ben@x.example");
// Central noon on a date (CST in winter: UTC-6)
const at = (iso, hhmm = "12:00") => { const [h, m] = hhmm.split(":").map(Number); return C.centralMidnight(iso) + (h * 60 + m) * 60e3; };

// ---- fixture apps for the snapshot, through the real year.js assembler
const appAnswers = {
  run: { cards: [{ big: "8:12", small: "best mile" }], family: [] },
  tracks: { cards: [{ big: "7:58", small: "best mile on the track" }], family: [] },
  chores: { cards: [{ big: "212", small: "chores done" }], family: [] },
  todo: { cards: [{ big: "40", small: "to-dos finished" }], family: [] },
  games: { cards: [{ big: "9,140", small: "best Wordplay score" }], family: [] },
  trips: { cards: [{ big: "3", small: "trips: Great Lakes, Branson, Galveston" }], family: [] },
  quiz: { cards: [{ big: "50", small: "quizzes" }], family: [] },   // not part of the snapshot
};
const fakeApps = Object.keys(appAnswers).map((key) => ({ key, name: key[0].toUpperCase() + key.slice(1), target: `http://fake/${key}`, year: "/api/year" }));
const snapAsked = [];
const fetchImpl = async (url, opt) => {
  const key = url.split("/")[3];
  snapAsked.push(`${key}:${opt.headers.who}`);
  return { ok: true, json: async () => appAnswers[key] };
};
const assemble = (y, v) => yearReview.assemble(y, v, { apps: fakeApps, canSee, headers: (email) => ({ who: email }), fetchImpl });

function make(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "capsule-"));
  let clock = at("2026-12-25");
  const cap = C.createCapsule({ file: path.join(dir, "capsule.json"), people, now: () => clock, chainInfo: info, client, assemble, ...extra });
  return { cap, dir, set: (iso, hhmm) => { clock = at(iso, hhmm); }, file: path.join(dir, "capsule.json") };
}
// Moves Date.now() too, for tlock's own "too early" check.
const withDate = async (t, ms, fn) => { t.mock.timers.enable({ apis: ["Date"], now: ms }); try { return await fn(); } finally { t.mock.timers.reset(); } };

test("dates: the 18th birthday, the writing window, midnight Central, the drand round", () => {
  assert.strictEqual(C.eighteenth("2010-06-01"), "2028-06-01");
  assert.strictEqual(C.eighteenth("2012-02-29"), "2030-03-01");   // no Feb 29 in 2030
  assert.strictEqual(C.eighteenth("2008-02-29"), "2026-03-01");
  assert.strictEqual(C.windowYear("2026-12-23"), null);
  assert.strictEqual(C.windowYear("2026-12-24"), 2026);
  assert.strictEqual(C.windowYear("2026-12-31"), 2026);
  assert.strictEqual(C.windowYear("2027-01-01"), 2026);
  assert.strictEqual(C.windowYear("2027-01-02"), null);
  assert.strictEqual(new Date(C.centralMidnight("2028-06-01")).toISOString(), "2028-06-01T05:00:00.000Z");   // CDT
  assert.strictEqual(new Date(C.centralMidnight("2028-01-15")).toISOString(), "2028-01-15T06:00:00.000Z");   // CST
  const ms = C.centralMidnight("2028-06-01"), r = C.roundFor(ms, defaultChainInfo);
  const time = (n) => (defaultChainInfo.genesis_time + (n - 1) * defaultChainInfo.period) * 1000;
  assert.ok(time(r) >= ms && time(r - 1) < ms, "the first quicknet round at or after midnight");
});

test("seal and open: a round trip against the fixture chain, opened on the 18th birthday and not a day before", async (t) => {
  const { cap, set } = make();
  assert.strictEqual(cap.setBirth(V.alex, AVA, "2010-06-01").status, 200);
  const a = await cap.seal(V.ava, AVA, "Dear future me,\nI hope you still like horses.");
  assert.strictEqual(a.status, 200, JSON.stringify(a));
  assert.deepStrictEqual(a.body, { ok: true, letters: 1, opens: "2028-06-01" });
  assert.strictEqual((await cap.seal(V.alex, AVA, "Ava, we are so proud of you.")).body.letters, 2);
  assert.strictEqual((await cap.seal(V.mom, AVA, "Love you to the moon.")).body.letters, 3);
  asked.length = 0;

  set("2028-05-31", "23:59");
  const early = await cap.open(V.ava);
  assert.strictEqual(early.status, 403);
  assert.match(early.error, /opens on 2028-06-01/);
  assert.strictEqual(asked.length, 0, "never asks drand before the birthday");

  set("2028-06-01", "08:00");
  const o = await withDate(t, at("2028-06-01", "08:00"), () => cap.open(V.ava));
  assert.strictEqual(o.status, 200, JSON.stringify(o));
  assert.deepStrictEqual(o.body.letters.map((l) => [l.from, l.written, l.text]), [
    ["Ava", "2026-12-25", "Dear future me,\nI hope you still like horses."],
    ["Alex", "2026-12-25", "Ava, we are so proud of you."],
    ["Sam", "2026-12-25", "Love you to the moon."],
  ]);
  const round = C.roundFor(C.centralMidnight("2028-06-01"), info);
  assert.ok(asked.every((r) => r === round), "each letter is locked to the birthday's round");
  assert.ok(!(await cap.open(V.alex)).body, "Alex cannot open Ava's capsule, even after the birthday");
  assert.strictEqual((await cap.open(V.ben)).status, 403, "Ben's capsule has no date");
});

test("tlock itself refuses before the round: a sealed letter cannot be opened early even by calling it directly", async (t) => {
  const { cap, file } = make();
  cap.setBirth(V.mom, BEN, "2012-03-04");
  await cap.seal(V.ben, BEN, "secret plan");
  const ct = JSON.parse(fs.readFileSync(file, "utf8")).items.find((i) => i.kind === "letter").ct;
  const { timelockDecrypt } = require("tlock-js");
  await withDate(t, at("2027-01-01"), () => assert.rejects(timelockDecrypt(ct, client), /too early/));
});

test("ciphertext only at rest: no letter text in the data file, the folder, the logs or a refused request", async (t) => {
  const { cap, dir } = make();
  const secret = "Zebra-marmalade-41 the treehouse key is under the blue rock";
  const logs = [];
  for (const k of ["log", "error", "warn", "info"]) t.mock.method(console, k, (...a) => logs.push(a.map(String).join(" ")));
  const app = express();
  cap.mount(app, (req) => V[req.get("x-who")] || {});
  const srv = app.listen(0);
  await new Promise((r) => srv.once("listening", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const req = (who, method, url, body, raw) => fetch(base + url, { method, headers: { "x-who": who, "Content-Type": "application/json" }, body: raw ?? (body && JSON.stringify(body)) });
    assert.strictEqual((await req("alex", "PUT", `/_hub/capsule/birth/${AVA}`, { date: "2010-06-01" })).status, 200);
    assert.strictEqual((await req("ava", "POST", `/_hub/capsule/seal/${AVA}`, { text: secret })).status, 200);
    const bad = await req("ava", "POST", `/_hub/capsule/seal/${AVA}`, null, `{"text": "${secret}`);   // broken JSON holding the letter
    assert.strictEqual(bad.status, 400);
    assert.ok(!(await bad.text()).includes("Zebra"));
    const big = await req("alex", "POST", `/_hub/capsule/seal/${AVA}`, { text: secret + "x".repeat(120000) });
    assert.strictEqual(big.status, 413);
    const s = await (await req("alex", "GET", "/_hub/capsule")).text();
    assert.ok(!s.includes("Zebra"));
  } finally { srv.close(); }
  const forms = [secret, "Zebra-marmalade", Buffer.from(secret).toString("base64").slice(0, 24), Buffer.from(secret).toString("hex").slice(0, 32)];
  for (const f of fs.readdirSync(dir)) {
    const body = fs.readFileSync(path.join(dir, f), "utf8");
    for (const x of forms) assert.ok(!body.includes(x), `${f} must not hold the letter (${x.slice(0, 12)}...)`);
  }
  const d = JSON.parse(fs.readFileSync(path.join(dir, "capsule.json"), "utf8"));
  assert.ok(d.items.length >= 1 && d.items.every((i) => i.ct.startsWith("-----BEGIN AGE ENCRYPTED FILE-----")));
  assert.deepStrictEqual(Object.keys(d.items[0]).sort(), ["by", "chain", "ct", "id", "kid", "kind", "opens", "round", "sealed_at", "year"]);
  for (const x of forms) assert.ok(!logs.join("\n").includes(x), "nothing in the logs");
});

test("a kid sees only their own capsule; the extended family sees none; a kid cannot write in a sibling's", async () => {
  const { cap } = make();
  cap.setBirth(V.alex, AVA, "2010-06-01");
  cap.setBirth(V.alex, BEN, "2012-03-04");
  await cap.seal(V.alex, BEN, "Ben, keep building things.");
  const ava = cap.state(V.ava);
  assert.deepStrictEqual(ava.kids.map((k) => k.name), ["Ava"]);
  assert.ok(!JSON.stringify(ava).includes("Ben"));
  assert.deepStrictEqual(cap.state(V.alex).kids.map((k) => `${k.name}:${k.letters}`), ["Ava:0", "Ben:1"]);
  assert.strictEqual(cap.state(V.bro), null);
  assert.strictEqual((await cap.seal(V.ava, BEN, "hi Ben")).status, 404);
  assert.strictEqual((await cap.seal(V.bro, BEN, "hi")).status, 403);
  assert.strictEqual(cap.state(V.alex).kids[1].letters, 1, "nothing added by the refused letters");
  // after sealing, everyone sees only the count and the date
  const ben = cap.state(V.ben).kids[0];
  assert.strictEqual(ben.letters, 1);
  assert.strictEqual(ben.opens, "2030-03-04");
  assert.ok(!JSON.stringify(cap.state(V.ben)).includes("keep building"));
});

test("birth dates: parents only, typed once, locked once a letter is sealed", async () => {
  const { cap } = make();
  assert.strictEqual(cap.setBirth(V.ava, AVA, "2010-06-01").status, 403);
  assert.strictEqual(cap.setBirth(V.bro, AVA, "2010-06-01").status, 403);
  assert.strictEqual(cap.setBirth(V.alex, AVA, "2010-13-01").status, 400);
  assert.strictEqual(cap.setBirth(V.alex, AVA, "2008-01-01").status, 400, "already 18");
  assert.strictEqual((await cap.seal(V.ava, AVA, "too soon")).status, 409, "no date yet: nothing sealed, nothing saved");
  assert.strictEqual(cap.setBirth(V.mom, AVA, "2010-06-02").status, 200);
  assert.strictEqual(cap.setBirth(V.alex, AVA, "2010-06-01").status, 200, "fixable until a letter is sealed");
  assert.strictEqual(cap.state(V.alex).kids[0].birth, "2010-06-01");
  assert.strictEqual(cap.state(V.mom).kids[0].birth, "2010-06-01");
  const kid = cap.state(V.ava);
  assert.ok(!("birth" in kid.kids[0]) && !JSON.stringify(kid).includes("2010-06-01"), "the kid's answer holds no birth date");
  await cap.seal(V.ava, AVA, "hello");
  assert.strictEqual(cap.setBirth(V.alex, AVA, "2010-07-01").status, 409);
  assert.strictEqual(cap.state(V.alex).kids[0].birth_locked, true);
});

test("the writing window: Dec 24 to the end of Jan 1, one letter per writer per kid per year", async () => {
  const { cap, set } = make();
  cap.setBirth(V.alex, AVA, "2010-06-01");
  set("2026-12-23", "23:59");
  assert.strictEqual((await cap.seal(V.ava, AVA, "x")).status, 403);
  assert.strictEqual(cap.state(V.ava).window.open, false);
  set("2026-12-24", "00:00");
  assert.strictEqual((await cap.seal(V.ava, AVA, "first")).status, 200);
  assert.strictEqual((await cap.seal(V.ava, AVA, "second")).status, 409);
  set("2027-01-01", "23:30");
  assert.strictEqual((await cap.seal(V.alex, AVA, "new year's day")).status, 200);
  assert.deepStrictEqual(cap.state(V.alex).kids[0].writers.map((w) => `${w.name}:${w.sealed}`), ["Ava (to self):true", "Alex:true", "Sam:false"]);
  set("2027-01-02", "00:00");
  assert.strictEqual((await cap.seal(V.mom, AVA, "late")).status, 403);
  set("2027-12-24", "09:00");
  assert.strictEqual((await cap.seal(V.ava, AVA, "a new year, a new letter")).status, 200);
  assert.strictEqual(cap.state(V.ava).kids[0].letters, 3);
  assert.strictEqual((await cap.seal(V.ava, AVA, "")).status, 400);
});

test("the snapshot: the kid's own year from Run, Tracks, Chores, To-do, Games and Trips, sealed once a year with the letters", async (t) => {
  const { cap, set, file } = make();
  cap.setBirth(V.alex, AVA, "2010-06-01");
  snapAsked.length = 0;
  await cap.seal(V.alex, AVA, "letter one");
  await cap.seal(V.ava, AVA, "letter two");
  assert.ok(snapAsked.length && snapAsked.every((a) => a.endsWith(":ava@x.example")), "built as the kid, not as the writer");
  const items = JSON.parse(fs.readFileSync(file, "utf8")).items;
  assert.strictEqual(items.filter((i) => i.kind === "snapshot").length, 1);
  assert.ok(!fs.readFileSync(file, "utf8").includes("Wordplay"), "the snapshot is sealed too");
  set("2028-06-01");
  const o = await withDate(t, at("2028-06-01"), () => cap.open(V.ava));
  assert.strictEqual(o.status, 200, JSON.stringify(o));
  assert.strictEqual(o.body.letters.length, 2);
  const snap = o.body.snapshots[0];
  assert.strictEqual(snap.year, 2026);
  assert.deepStrictEqual(snap.apps.map((a) => a.name), ["Run", "Tracks", "Chores", "Todo", "Games", "Trips"]);
  assert.strictEqual(snap.apps.find((a) => a.name === "Games").cards[0].small, "best Wordplay score");
});

test("a snapshot that fails is tried again with the next letter; the letter is sealed either way", async () => {
  let down = true;
  const { cap, file } = make({ assemble: async (y, v) => (down ? { mine: [], skipped: [{ app: "run", error: "timeout" }] } : assemble(y, v)) });
  cap.setBirth(V.alex, AVA, "2010-06-01");
  assert.strictEqual((await cap.seal(V.alex, AVA, "one")).status, 200);
  assert.strictEqual(JSON.parse(fs.readFileSync(file, "utf8")).items.filter((i) => i.kind === "snapshot").length, 0);
  down = false;
  await cap.seal(V.mom, AVA, "two");
  assert.strictEqual(JSON.parse(fs.readFileSync(file, "utf8")).items.filter((i) => i.kind === "snapshot").length, 1);
});

test("opening needs drand: if it cannot be reached, the letters stay sealed and the kid is told", async (t) => {
  const { cap, set } = make({ client: { ...client, get: async () => { throw new Error("ECONNREFUSED"); } } });
  cap.setBirth(V.alex, AVA, "2010-06-01");
  await cap.seal(V.ava, AVA, "hello");
  set("2028-06-01");
  const o = await withDate(t, at("2028-06-01"), () => cap.open(V.ava));
  assert.strictEqual(o.status, 503);
  assert.match(o.error, /drand/);
});

test("the home card: writers during the window; the kid's own when it opens", async () => {
  const { cap, set } = make();
  set("2026-12-20");
  assert.strictEqual(cap.card(V.ava), null);
  set("2026-12-24");
  assert.strictEqual(cap.card(V.alex), null, "no birth dates yet: nothing to write in");
  cap.setBirth(V.alex, AVA, "2010-06-01");
  assert.strictEqual(cap.card(V.alex).link, "/capsule/");
  assert.strictEqual(cap.card(V.ben), null);
  await cap.seal(V.ava, AVA, "hi");
  assert.strictEqual(cap.card(V.ava), null, "written: no card");
  set("2028-06-01");
  assert.strictEqual(cap.card(V.ava).title, "Your time capsule is open");
  assert.strictEqual(cap.card(V.alex), null);
  assert.strictEqual(cap.card(V.bro), null);
});

test("pushes: the household on Dec 24, Alex on Dec 31 with who hasn't written, Alex on the 18th birthday; each once", async () => {
  const { cap } = make();
  const sent = [];
  const send = async (m) => { sent.push(m); return { sent: m.to.length }; };
  cap.setBirth(V.alex, AVA, "2010-06-01");
  cap.setBirth(V.alex, BEN, "2012-03-04");
  await cap.pushTick(send, at("2026-12-24", "09:59"));
  assert.strictEqual(sent.length, 0);
  await cap.pushTick(send, at("2026-12-24", "10:00"));
  await cap.pushTick(send, at("2026-12-24", "10:10"));
  assert.strictEqual(sent.length, 1);
  assert.deepStrictEqual(sent[0].to, ["alex@x.example", "mom@x.example", "ava@x.example", "ben@x.example"]);
  assert.strictEqual(sent[0].link, "/capsule/");
  await cap.seal(V.ava, AVA, "a");
  await cap.seal(V.alex, AVA, "b");
  await cap.seal(V.mom, AVA, "c");
  await cap.seal(V.ben, BEN, "d");
  await cap.pushTick(send, at("2026-12-31", "10:00"));
  await cap.pushTick(send, at("2027-01-01", "08:00"));
  assert.strictEqual(sent.length, 2);
  assert.deepStrictEqual(sent[1].to, ["alex@x.example"]);
  assert.strictEqual(sent[1].body, "Not written yet. Ben: Alex, Sam.");
  assert.ok(!sent[1].body.includes("Ava"));
  await cap.pushTick(send, at("2028-06-01", "08:59"));
  assert.strictEqual(sent.length, 2);
  await cap.pushTick(send, at("2028-06-01", "09:00"));
  await cap.pushTick(send, at("2028-06-02", "09:00"));
  assert.strictEqual(sent.length, 3);
  assert.deepStrictEqual(sent[2].to, ["alex@x.example"]);
  assert.strictEqual(sent[2].title, "Ava's time capsule is open");
  assert.match(sent[2].body, /^3 letters unsealed/);
  for (const m of sent) assert.strictEqual(m.source, "capsule");
});

test("Dec 31: a kid with no birth date is named; everyone wrote = no reminder", async () => {
  const { cap } = make();
  const sent = [];
  cap.setBirth(V.alex, AVA, "2010-06-01");
  for (const v of [V.ava, V.alex, V.mom]) await cap.seal(v, AVA, "x");
  await cap.pushTick(async (m) => { sent.push(m); }, at("2026-12-31", "12:00"));
  assert.strictEqual(sent.find((m) => m.tag.startsWith("capsule-remind")).body, "Not written yet. Ben: no birth date yet, so nobody can write.");
  sent.length = 0;
  const two = make();
  two.cap.setBirth(V.alex, AVA, "2010-06-01");
  two.cap.setBirth(V.alex, BEN, "2012-03-04");
  for (const v of [V.ava, V.alex, V.mom]) await two.cap.seal(v, AVA, "x");
  for (const v of [V.ben, V.alex, V.mom]) await two.cap.seal(v, BEN, "x");
  await two.cap.pushTick(async (m) => { sent.push(m); }, at("2026-12-31", "12:00"));
  await two.cap.pushTick(async (m) => { sent.push(m); }, at("2027-01-01", "12:00"));
  assert.ok(!sent.some((m) => m.tag.startsWith("capsule-remind")));
});

test("the page script: the sealed list shows only the count and the date; the print view holds the letter being written", () => {
  const view = require("../public/capsule/capsule.js");
  const s = { role: "kid", me: "Ava", today: "2026-12-25", window: { open: true, year: 2026, to: "2027-01-01" },
    kids: [{ id: AVA, name: "Ava", letters: 3, opens: "2028-06-01", opened: false, writers: [], mine: { can_write: true, wrote: true } }] };
  const h = view.kidHtml(s, s.kids[0]);
  assert.match(h, /3 letters, opens June 1, 2028/);
  assert.ok(!/textarea/.test(h), "already written this year: no writing box");
  assert.ok(!/birth/i.test(h));
  const w = view.kidHtml({ ...s, kids: [] }, { ...s.kids[0], letters: 0, mine: { can_write: true, wrote: false } });
  assert.ok(w.indexOf("Print for the safe") > -1 && w.indexOf("Print for the safe") < w.indexOf("Seal until"), "Print comes before Seal");
  assert.match(view.printHtml(s, s.kids[0], "Dear <me>"), /Dear &lt;me&gt;/);
  assert.match(view.lettersHtml({ name: "Ava", letters: [{ from: "Alex", written: "2026-12-25", year: 2026, text: "<b>hi</b>" }], snapshots: [] }), /&lt;b&gt;hi/);
});

test("the real hub mounts it: household only, the page is served, nothing sealed by a GET", async () => {
  const { app, capsule } = require("../src/server");
  assert.strictEqual(capsule.file, process.env.CAPSULE_FILE);
  const srv = app.listen(0);
  await new Promise((r) => srv.once("listening", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const get = (who, url) => fetch(base + url, { headers: who ? { "Cf-Access-Authenticated-User-Email": who } : {} });
  try {
    const kid = await (await get("kid@x.example", "/_hub/capsule")).json();
    assert.strictEqual(kid.role, "kid");
    assert.deepStrictEqual(kid.kids.map((k) => k.name), ["Kid"]);
    assert.strictEqual((await get("alex@x.example", "/_hub/capsule")).status, 200);
    assert.strictEqual((await get("bro@y.example", "/_hub/capsule")).status, 403);
    assert.strictEqual((await get("", "/_hub/capsule")).status, 403);
    assert.strictEqual((await get("bro@y.example", "/_hub/capsule/open")).status, 403);
    assert.deepStrictEqual(await (await get("bro@y.example", "/_hub/capsule/card")).json(), { card: null });
    const page = await get("kid@x.example", "/capsule/");
    assert.strictEqual(page.status, 200);
    assert.match(await page.text(), /Time capsule/);
    assert.ok(!fs.existsSync(process.env.CAPSULE_FILE), "reading never writes the file");
  } finally { srv.close(); }
});
