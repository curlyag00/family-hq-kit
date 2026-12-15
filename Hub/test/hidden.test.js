/* Hide a Today item for yourself (2026-10-25): per person, keyed by id + due date, comes back with a new date, undo works, a foreign origin is refused. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubhide-"));
process.env.HIDDEN_ITEMS_FILE = path.join(tmp, "route-hidden.json");        // before the hub loads its own instance
process.env.INBOX_DIR = path.join(tmp, "inbox");
const { createHidden } = require("../src/hidden");

let clock = Date.parse("2026-10-25T12:00:00Z");
const mk = (name = "h.json") => createHidden({ file: path.join(tmp, name), now: () => clock });
const item = (id, due, extra = {}) => ({ id, due, title: `T ${id}`, app_name: "Remodel", ...extra });

test("hiding drops that item for that person only; the same item with a new date shows again", () => {
  const h = mk();
  const items = [item("inbox-ec00", "2026-10-25"), item("remodel-7", "2026-10-26"), item("house-1", null)];
  assert.deepStrictEqual(h.filter("alex@x", items), { items, hidden: 0 });
  assert.deepStrictEqual(h.hide("alex@x", item("inbox-ec00", "2026-10-25")), { ok: true });
  const alex = h.filter("alex@x", items);
  assert.deepStrictEqual([alex.items.map((i) => i.id), alex.hidden], [["remodel-7", "house-1"], 1]);
  assert.strictEqual(h.filter("mar@x", items).items.length, 3, "nobody else is affected");
  assert.strictEqual(h.filter("alex@x", [item("inbox-ec00", "2026-10-26")]).items.length, 1, "a new date is a new item");
  h.hide("alex@x", item("house-1", null));
  assert.strictEqual(h.filter("alex@x", items).hidden, 2, "an item with no date can be hidden too");
});

test("bring back: the list names what is hidden, unhide restores it, and it survives a restart", () => {
  const h = mk("h2.json");
  h.hide("alex@x", item("a-1", "2026-10-25", { title: "Lee's sent a schedule", app_name: "Inbox" }));
  assert.deepStrictEqual(mk("h2.json").list("alex@x").items, [{ id: "a-1", due: "2026-10-25", title: "Lee's sent a schedule", app_name: "Inbox" }]);
  assert.deepStrictEqual(h.unhide("alex@x", { id: "a-1", due: "2026-10-25" }), { ok: true });
  assert.deepStrictEqual(h.list("alex@x").items, []);
  assert.deepStrictEqual(h.unhide("alex@x", { id: "nothing", due: null }), { ok: true }, "unhiding what is not hidden is fine");
  assert.strictEqual(h.filter("alex@x", [item("a-1", "2026-10-25")]).hidden, 0);
});

test("entries expire after 45 days, bad input is refused, no email means nothing is saved", () => {
  const h = mk("h3.json");
  h.hide("alex@x", item("old-1", "2026-10-25"));
  clock += 46 * 864e5;
  assert.deepStrictEqual([h.list("alex@x").items, h.filter("alex@x", [item("old-1", "2026-10-25")]).hidden], [[], 0]);
  assert.strictEqual(h.hide("alex@x", { id: "" }).status, 400);
  assert.strictEqual(h.hide("", item("x-1", null)).status, 400);
  assert.strictEqual(h.unhide(undefined, item("x-1", null)).status, 400);
  const odd = mk("h4.json");
  odd.hide("alex@x", { id: "x-2", due: "next week", title: "<script>alert(1)</script> Big\n\tTitle", app_name: "A<b>" });
  const [e] = odd.list("alex@x").items;
  assert.deepStrictEqual([e.due, /[<>\n]/.test(e.title + e.app_name)], [null, false]);
  fs.writeFileSync(path.join(tmp, "h5.json"), "not json");
  assert.deepStrictEqual(mk("h5.json").filter("alex@x", [item("a", null)]), { items: [item("a", null)], hidden: 0 }, "a damaged file hides nothing");
  clock = Date.parse("2026-10-25T12:00:00Z");
});

test("mute: one tap stops a whole kind (Lee's crew has a row per day), only for that person, and it can be brought back", () => {
  const { kindOf } = require("../src/hidden");
  assert.deepStrictEqual(["remodel-schedule-12", "inbox-ec00f4037c76", "remodel-ledger-stale", "turf-T07"].map(kindOf), ["remodel-schedule-", "inbox-", "remodel-ledger-stale", "turf-T07"]);   // a letter before the number (turf-T07) is its own kind: muting never guesses wider than the dash
  const h = mk("h6.json");
  const crew = (n, due) => item(`remodel-schedule-${n}`, due);
  const all = [crew(12, "2026-10-30"), crew(13, "2026-10-31"), item("remodel-draw-2", "2026-10-31"), item("remodel-schedule-notes", null), item("turf-T07", null), item("turf-Tank-low", null)];
  assert.deepStrictEqual(h.mute("alex@x", crew(12, "2026-10-30")), { ok: true, prefix: "remodel-schedule-" });
  const alex = h.filter("alex@x", all);
  assert.deepStrictEqual([alex.items.map((i) => i.id), alex.hidden], [["remodel-draw-2", "remodel-schedule-notes", "turf-T07", "turf-Tank-low"], 2], "every day of the crew goes, payments and other ids stay");
  assert.strictEqual(h.filter("mar@x", all).items.length, 6, "nobody else is affected");
  h.mute("alex@x", item("turf-T07", null));
  assert.deepStrictEqual(h.filter("alex@x", [item("turf-T07", null), item("turf-T08", null), item("turf-Tank-low", null)]).items.map((i) => i.id), ["turf-T08", "turf-Tank-low"], "an id without a dash before its number mutes only itself");
  assert.deepStrictEqual(mk("h6.json").list("alex@x").muted.map((m) => m.prefix).sort(), ["remodel-schedule-", "turf-T07"], "survives a restart");
  clock += 400 * 864e5;
  assert.strictEqual(mk("h6.json").filter("alex@x", [crew(99, "2027-12-01")]).hidden, 1, "a mute does not expire");
  clock -= 400 * 864e5;
  assert.deepStrictEqual(h.unmute("alex@x", { prefix: "remodel-schedule-" }), { ok: true });
  assert.strictEqual(h.filter("alex@x", [crew(12, "2026-10-30")]).hidden, 0);
  assert.strictEqual(h.mute("", crew(1, null)).status, 400);
  assert.strictEqual(h.mute("alex@x", { id: "" }).status, 400);
});

test("snooze: hidden until the date you pick, then it shows again; bad dates are refused", () => {
  clock = Date.parse("2026-10-30T12:00:00Z");
  const h = mk("h7.json");
  const it = item("house-9", "2026-10-30");
  assert.strictEqual(h.hide("alex@x", { ...it, until: "2026-10-30" }).status, 400, "today is not tomorrow");
  assert.strictEqual(h.hide("alex@x", { ...it, until: "soon" }).status, 400);
  assert.strictEqual(h.hide("alex@x", { ...it, until: "2027-06-01" }).status, 400, "more than four months out");
  assert.deepStrictEqual(h.hide("alex@x", { ...it, until: "2026-11-02" }), { ok: true });
  assert.strictEqual(h.filter("alex@x", [it]).hidden, 1);
  assert.strictEqual(h.list("alex@x").items[0].until, "2026-11-02");
  clock = Date.parse("2026-11-02T08:00:00Z");
  assert.deepStrictEqual([h.filter("alex@x", [it]).hidden, h.list("alex@x").items], [0, []], "on the day it is back");
  clock = Date.parse("2026-10-25T12:00:00Z");
});

test("through the hub: hide and bring back with the Access email, refused from another site and without an email", async () => {
  const { app } = require("../src/server");
  const srv = app.listen(0); await new Promise((r) => srv.once("listening", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const alex = { "Cf-Access-Authenticated-User-Email": "alex@example.com", "Content-Type": "application/json" };
  const post = (p, body, headers = alex) => fetch(`${base}/_hub/today/${p}`, { method: "POST", headers, body: JSON.stringify(body) });
  try {
    const it = { id: "inbox-ec00f4037c76", due: "2026-10-25", title: "Lee's sent a schedule", app_name: "Inbox" };
    assert.strictEqual((await post("hide", it)).status, 200);
    assert.deepStrictEqual((await (await fetch(`${base}/_hub/today/hidden`, { headers: alex })).json()).items.map((i) => i.id), [it.id]);
    assert.deepStrictEqual((await (await fetch(`${base}/_hub/today/hidden`, { headers: { "Cf-Access-Authenticated-User-Email": "kid@example.com" } })).json()).items, [], "someone else sees nothing");
    assert.strictEqual((await post("hide", it, { ...alex, Origin: "https://evil.example" })).status, 403);
    assert.strictEqual((await post("hide", it, { "Content-Type": "application/json" })).status, 400, "no Access email");
    assert.strictEqual((await post("unhide", it)).status, 200);
    assert.deepStrictEqual((await (await fetch(`${base}/_hub/today/hidden`, { headers: alex })).json()).items, []);
  } finally { srv.close(); }
});

test("an item dated today is hidden by id alone, so tomorrow's copy stays hidden", () => {
  const h = mk("h-today.json");
  h.hide("alex@x", { id: "problem-side-brush", due: null, title: "Side brush" });
  assert.strictEqual(h.filter("alex@x", [item("problem-side-brush", "2026-11-02")], "2026-11-02").hidden, 1);
  assert.strictEqual(h.filter("alex@x", [item("problem-side-brush", "2026-11-03")], "2026-11-03").hidden, 1, "next day, new date, still hidden");
  assert.strictEqual(h.filter("alex@x", [item("problem-side-brush", "2026-11-09")], "2026-11-03").hidden, 0, "a future-dated item is not affected");
});
