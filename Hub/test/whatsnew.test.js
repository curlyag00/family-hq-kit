const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubnew-"));
const file = path.join(tmp, "whatsnew.json"), seenFile = path.join(tmp, "data", "seen.json");
process.env.WHATSNEW_FILE = file; process.env.WHATSNEW_SEEN_FILE = path.join(tmp, "hub-seen.json");   // before the hub loads its own instance
const { createWhatsNew } = require("../src/whatsnew");
const E = (id, o = {}) => ({ id, title: `T ${id}`, text: "words", ...o });
const write = (list) => fs.writeFileSync(file, JSON.stringify(list));
const mk = (today = "2026-10-25") => createWhatsNew({ file, seenFile, today: () => today });
const V = (email, level = {}) => ({ email, private: false, adults: false, ...level });
const ALEX = V("alex@x", { private: true, adults: true }), SAM = V("mar@x", { adults: true }), KID = V("kid@x");

test("a new person sees the last two weeks, newest first, filtered by who may see each entry", () => {
  write([E("2026-10-24-01"), E("2026-10-24-02", { access: "adults" }), E("2026-10-24-03", { access: "private" }), E("2026-09-01-01")]);
  const n = mk();
  assert.deepStrictEqual(n.forViewer(ALEX).items.map((i) => i.id), ["2026-10-24-03", "2026-10-24-02", "2026-10-24-01"]);
  assert.deepStrictEqual(n.forViewer(SAM).items.map((i) => i.id), ["2026-10-24-02", "2026-10-24-01"]);
  assert.deepStrictEqual(n.forViewer(KID).items.map((i) => i.id), ["2026-10-24-01"]);
});

test("dismiss is per person and only moves forward; later entries show again", () => {
  write([E("2026-10-24-01"), E("2026-10-24-02")]);
  const n = mk();
  assert.deepStrictEqual(n.dismiss(KID, "2026-10-24-02"), { ok: true });
  assert.strictEqual(n.forViewer(KID).items.length, 0);
  assert.strictEqual(n.forViewer(SAM).items.length, 2, "nobody else is affected");
  n.dismiss(KID, "2026-10-24-01");
  assert.strictEqual(n.forViewer(KID).through, "2026-10-24-02", "never goes back");
  write([E("2026-10-24-01"), E("2026-10-24-02"), E("2026-10-26-01")]);
  assert.deepStrictEqual(mk("2026-10-27").forViewer(KID).items.map((i) => i.id), ["2026-10-26-01"]);
  // the person's record survives a restart
  assert.strictEqual(createWhatsNew({ file, seenFile }).forViewer(KID).through, "2026-10-24-02");
});

test("old entries a dismissed person has not seen still show (the two-week window is for new people only), at most eight", () => {
  write(Array.from({ length: 12 }, (_, i) => E(`2026-08-01-${String(i + 1).padStart(2, "0")}`)));
  const n = mk("2026-10-25");
  assert.strictEqual(n.forViewer(V("new@x")).items.length, 0, "a new person: nothing older than two weeks");
  n.dismiss(V("old@x"), "2026-08-01-01");
  assert.strictEqual(n.forViewer(V("old@x")).items.length, 8);
});

test("bad input: no email, an unknown id, junk entries and links", () => {
  write([E("2026-10-24-01", { link: "javascript:alert(1)", title: "<b>Hi</b>" }), { id: "nope", title: "x" }, E("2026-10-24-02", { link: "/vehicles/" }), null]);
  const n = mk(), fresh = V("fresh@x");
  assert.strictEqual(n.dismiss(V(null), "2026-10-24-01").status, 400);
  assert.strictEqual(n.dismiss(fresh, "2099-01-01-01").status, 400);
  const items = n.forViewer(fresh).items;
  assert.deepStrictEqual(items.map((i) => [i.id, i.link, i.title]), [["2026-10-24-02", "/vehicles/", "T 2026-10-24-02"], ["2026-10-24-01", null, "b Hi /b"]]);
  assert.strictEqual(n.forViewer(V(null)).through, null);
  fs.writeFileSync(file, "not json");
  assert.deepStrictEqual(mk().forViewer(fresh).items, []);
});

test("the committed whatsnew.json is valid: ids in order, no duplicates, every link local", () => {
  const list = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "whatsnew.json"), "utf8"));
  const ids = list.map((e) => e.id);
  assert.strictEqual(new Set(ids).size, ids.length);
  assert.deepStrictEqual(ids, [...ids].sort().reverse(), "newest first");
  for (const e of list) { assert.match(e.id, /^\d{4}-\d{2}-\d{2}-\d{2}$/); assert.ok(e.title && e.text, e.id); assert.ok(!e.link || /^\/[a-z0-9_\-/.#?=&]*$/i.test(e.link), e.id); }
  assert.strictEqual(createWhatsNew({ file: path.join(__dirname, "..", "whatsnew.json"), seenFile }).entries().length, list.length);
});

test("through the hub: Alex sees his, a kid does not, dismiss sticks, a foreign origin is refused", async () => {
  write([E(new Date().toISOString().slice(0, 10) + "-01", { access: "private" }), E(new Date().toISOString().slice(0, 10) + "-02")]);
  const { app } = require("../src/server");
  const srv = app.listen(0); await new Promise((r) => srv.once("listening", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const as = (email) => ({ "Cf-Access-Authenticated-User-Email": email });
  try {
    const alex = await (await fetch(`${base}/_hub/whatsnew`, { headers: as("alex@example.com") })).json();
    const kid = await (await fetch(`${base}/_hub/whatsnew`, { headers: as("kid@example.com") })).json();
    assert.deepStrictEqual([alex.items.length, kid.items.length], [2, 1]);
    const post = (email, o = {}) => fetch(`${base}/_hub/whatsnew/dismiss`, { method: "POST", headers: { "Content-Type": "application/json", ...as(email), ...o }, body: JSON.stringify({ through: kid.items[0].id }) });
    assert.strictEqual((await post("kid@example.com", { Origin: "https://evil.example" })).status, 403);
    assert.strictEqual((await post("kid@example.com")).status, 200);
    assert.strictEqual((await (await fetch(`${base}/_hub/whatsnew`, { headers: as("kid@example.com") })).json()).items.length, 0);
    assert.strictEqual((await (await fetch(`${base}/_hub/whatsnew`, { headers: as("alex@example.com") })).json()).items.length, 2);
  } finally { srv.close(); }
});

test("HB2-12 history: every entry the person may see, newest first, however old or dismissed", () => {
  write([E("2026-01-05-01"), E("2026-09-01-01", { access: "private" }), E("2026-10-24-01", { access: "adults" })]);
  const n = mk();
  n.dismiss(ALEX, "2026-10-24-01");
  assert.deepStrictEqual(n.history(ALEX).map((i) => i.id), ["2026-10-24-01", "2026-09-01-01", "2026-01-05-01"]);
  assert.deepStrictEqual(n.history(SAM).map((i) => i.id), ["2026-10-24-01", "2026-01-05-01"]);
  assert.deepStrictEqual(n.history(KID).map((i) => i.id), ["2026-01-05-01"]);
});
