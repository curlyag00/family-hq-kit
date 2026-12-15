const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pushAlex, fullLink } = require("../hubpush");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hubpush-"));
const tokenFile = path.join(dir, "push-token.txt");
fs.writeFileSync(tokenFile, "t".repeat(64) + "\n");
process.env.HUB_PUSH_TOKEN_FILE = tokenFile;
delete process.env.HUB_PUSH; // this file tests sending against a fake hub (never the real one); a runner's HUB_PUSH=off would stop it

const reply = (status, json) => async () => ({ ok: status < 400, status, json: async () => json });

test("hub paths become full links; other links pass through", () => {
  assert.equal(fullLink("/tech/"), "https://apps.family.example/tech/");
  assert.equal(fullLink("https://apps.family.example/x/"), "https://apps.family.example/x/");
  assert.equal(fullLink(), "");
});

test("sends the token, Alex, title, link and tag; ok only when a phone was reached", async () => {
  let seen;
  const fetchImpl = async (url, o) => { seen = { url, o }; return { ok: true, status: 200, json: async () => ({ sent: 1 }) }; };
  const r = await pushAlex({ title: "Deal watch", body: "TV", link: "/deals/", tag: "deal", source: "deals" }, { fetchImpl });
  assert.deepEqual(r, { ok: true, sent: 1 });
  assert.match(seen.url, /\/_hub\/push\/send$/);
  assert.equal(seen.o.headers["X-Push-Token"], "t".repeat(64));
  const b = JSON.parse(seen.o.body);
  assert.equal(b.to, "alex@example.com"); assert.equal(b.link, "https://apps.family.example/deals/"); assert.equal(b.tag, "deal"); assert.equal(b.source, "deals");
});

test("HUB_PUSH=off sends nothing at all", async () => {
  process.env.HUB_PUSH = "off";
  let called = false;
  const r = await pushAlex({ title: "x" }, { fetchImpl: async () => { called = true; return {}; } });
  delete process.env.HUB_PUSH;
  assert.equal(r.ok, false); assert.equal(called, false);
});

test("zero sent, an error status, a dead hub and a missing token file are all not ok, and never throw", async () => {
  assert.equal((await pushAlex({ title: "x" }, { fetchImpl: reply(200, { sent: 0, skipped: "no phone registered" }) })).ok, false);
  const bad = await pushAlex({ title: "x" }, { fetchImpl: reply(401, { error: "Not allowed." }) });
  assert.equal(bad.ok, false); assert.match(bad.error, /401/);
  const down = await pushAlex({ title: "x" }, { fetchImpl: async () => { throw new Error("ECONNREFUSED"); } });
  assert.equal(down.ok, false); assert.match(down.error, /unreachable/);
  process.env.HUB_PUSH_TOKEN_FILE = path.join(dir, "missing.txt");
  const none = await pushAlex({ title: "x" }, { fetchImpl: reply(200, { sent: 1 }) });
  process.env.HUB_PUSH_TOKEN_FILE = tokenFile;
  assert.equal(none.ok, false); assert.match(none.error, /token/);
});

test("urgency and app are sent; held or muted by the hub counts as handled so nobody falls back to a buzz", async () => {
  let body;
  const fetchImpl = async (url, o) => { body = JSON.parse(o.body); return { ok: true, status: 200, json: async () => ({ sent: 0, held: 1 }) }; };
  const r = await pushAlex({ title: "x", urgency: "urgent", app: "deals" }, { fetchImpl });
  assert.equal(body.urgency, "urgent"); assert.equal(body.app, "deals");
  assert.deepEqual(r, { ok: true, sent: 0, held: 1, muted: 0 });
  const m = await pushAlex({ title: "x" }, { fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ sent: 0, muted: 1 }) }) });
  assert.equal(m.ok, true);
});

test("cheer posts one kid's well-done line to the hub's event door, marked as a cheer with its moment key", async () => {
  const { cheer } = require("../hubpush");
  let seen;
  const fetchImpl = async (url, o) => { seen = { url, o }; return { ok: true, status: 200, json: async () => ({ ok: true, stored: 1 }) }; };
  const r = await cheer({ to: "kid@example.com", app: "chores", what: "Well done!", key: "chores-done-1" }, { fetchImpl });
  assert.deepEqual(r, { ok: true, stored: 1 });
  assert.match(seen.url, /\/_hub\/events$/);
  const b = JSON.parse(seen.o.body);
  assert.deepEqual([b.to, b.cheer, b.key, b.app], [["kid@example.com"], true, "chores-done-1", "chores"]);
  assert.equal((await cheer({ to: "kid@example.com", app: "chores", what: "x" }, { fetchImpl })).ok, false, "a key is required");
  process.env.HUB_PUSH = "off";
  let called = false;
  await cheer({ to: "k@x.example", app: "chores", what: "x", key: "k" }, { fetchImpl: async () => { called = true; return {}; } });
  delete process.env.HUB_PUSH;
  assert.equal(called, false);
});

test("an alert kind is passed to the hub, which picks the recipients (2026-12-02)", async () => {
  let b;
  const fetchImpl = async (url, o) => { b = JSON.parse(o.body); return { ok: true, status: 200, json: async () => ({ sent: 2 }) }; };
  const r = await pushAlex({ title: "Price drop", kind: "deals", app: "deals", source: "deals" }, { fetchImpl });
  assert.deepEqual(r, { ok: true, sent: 2 });
  assert.equal(b.kind, "deals"); assert.equal(b.app, "deals");
  await pushAlex({ title: "No kind" }, { fetchImpl });
  assert.equal(b.kind, undefined, "callers without a kind send none");
});

test("event posts one feed line (audience family by default, never a cheer); HUB_PUSH=off sends nothing (2026-12-12)", async () => {
  const { event } = require("../hubpush");
  let seen;
  const fetchImpl = async (url, o) => { seen = { url, o }; return { ok: true, status: 200, json: async () => ({ ok: true, stored: 5 }) }; };
  const r = await event({ app: "familytree", what: "The family reached Hanover", link: "/familytree/#/road", key: "road-1-3" }, { fetchImpl });
  assert.deepEqual(r, { ok: true, stored: 5 });
  assert.match(seen.url, /\/_hub\/events$/);
  const b = JSON.parse(seen.o.body);
  assert.deepEqual([b.app, b.audience, b.to, b.cheer, b.key], ["familytree", "family", undefined, undefined, "road-1-3"]);
  assert.equal((await event({ app: "familytree" }, { fetchImpl })).ok, false, "what is required");
  process.env.HUB_PUSH = "off";
  let called = false;
  await event({ app: "familytree", what: "x" }, { fetchImpl: async () => { called = true; return {}; } });
  delete process.env.HUB_PUSH;
  assert.equal(called, false);
});
