// BB-8: the household room list reader (Smart Home's local /api/rooms), case-insensitive matching, directLocal.
const test = require("node:test");
const assert = require("node:assert");
const { make, matchIn, directLocal } = require("../planrooms");

const feed = (rooms, status = 200) => { const f = async (url) => { f.urls.push(url); return { ok: status === 200, status, json: async () => ({ rooms }) }; }; f.urls = []; return f; };

test("reads the plan's rooms from Smart Home's local route, cleaned", async () => {
  const f = feed([{ name: "Kitchen", floor: "down" }, { name: "  Lily's  Room ", floor: "up" }, { name: "kitchen", floor: "up" }, { name: "<>", floor: "down" }, { name: 5 }, { name: "Patio", floor: "down", outdoor: true }]);
  const p = make({ url: "http://127.0.0.1:1", fetch: f });
  assert.deepStrictEqual(p.list(), { drawn: false, known: false, rooms: [], last_ok: null }, "nothing before the first read");
  assert.strictEqual(await p.refresh(), true);
  assert.strictEqual(f.urls[0], "http://127.0.0.1:1/api/rooms");
  const l = p.list();
  assert.strictEqual(l.drawn, true);
  assert.deepStrictEqual(l.rooms.map((r) => [r.name, r.floor_label, r.outdoor]), [["Kitchen", "Downstairs", false], ["Lily's Room", "Upstairs", false], ["Patio", "Downstairs", true]]);
});

test("match: case- and space-insensitive, unknown and blank give null", async () => {
  const p = make({ fetch: feed([{ name: "Primary Bedroom", floor: "up" }, { name: "Kitchen", floor: "down" }]) });
  await p.refresh();
  assert.strictEqual(p.match("primary  BEDROOM "), "Primary Bedroom");
  assert.strictEqual(p.match("KITCHEN"), "Kitchen");
  assert.strictEqual(p.match("Downstairs"), null);
  assert.strictEqual(p.match(""), null);
  assert.strictEqual(p.match(null), null);
  assert.strictEqual(matchIn([{ name: "Den" }], "den"), "Den");
});

test("Smart Home down or answering an error keeps the last good list", async () => {
  let ok = true;
  const p = make({ fetch: async () => { if (!ok) throw new Error("ECONNREFUSED"); return { ok: true, json: async () => ({ rooms: [{ name: "Den", floor: "down" }] }) }; } });
  await p.refresh();
  ok = false;
  assert.strictEqual(await p.refresh(), false);
  assert.deepStrictEqual(p.list().rooms.map((r) => r.name), ["Den"]);
  assert.match(p.health().error, /ECONNREFUSED/);
  const bad = make({ fetch: feed([], 403) });
  assert.strictEqual(await bad.refresh(), false);
  assert.strictEqual(bad.list().known, false);
});

test("onChange hears every good read", async () => {
  const p = make({ fetch: feed([{ name: "Den", floor: "down" }]) });
  const seen = [];
  p.onChange((rooms) => seen.push(rooms.length));
  await p.refresh(); await p.refresh();
  assert.deepStrictEqual(seen, [1, 1]);
});

test("directLocal: loopback with no proxy headers only", () => {
  const req = (ip, headers = {}) => ({ socket: { remoteAddress: ip }, headers });
  assert.strictEqual(directLocal(req("127.0.0.1")), true);
  assert.strictEqual(directLocal(req("::ffff:127.0.0.1")), true);
  assert.strictEqual(directLocal(req("::1")), true);
  assert.strictEqual(directLocal(req("10.20.4.20")), false);
  assert.strictEqual(directLocal(req("127.0.0.1", { "x-forwarded-host": "apps" })), false);
  assert.strictEqual(directLocal(req("127.0.0.1", { "cf-access-authenticated-user-email": "a@b" })), false);
  assert.strictEqual(directLocal(req("127.0.0.1", { forwarded: "for=1.2.3.4" })), false);
});
