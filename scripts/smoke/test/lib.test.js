const test = require("node:test");
const assert = require("node:assert");
const lib = require("../lib");
const fs = require("fs");
const path = require("path");

const reg = [
  { key: "house", target: "http://127.0.0.1:7801" },
  { key: "ledger", target: "http://127.0.0.1:8792", adults: true },
  { key: "grammy", target: "http://127.0.0.1:8810", private: true },
  { key: "grammymsg", target: "http://127.0.0.1:8810", basePath: "/family" },
];

test("access: private = Alex, adults = Alex + Sam, else everyone", () => {
  assert.deepStrictEqual(["alex", "sam", "kid"].map((w) => lib.expectedAccess({ private: true }, w)), [200, 403, 403]);
  assert.deepStrictEqual(["alex", "sam", "kid"].map((w) => lib.expectedAccess({ adults: true }, w)), [200, 200, 403]);
  assert.deepStrictEqual(["alex", "sam", "kid"].map((w) => lib.expectedAccess({}, w)), [200, 200, 200]);
});

test("coverage: an app missing from the table is a problem; so is one the hub does not know", { skip: "checks the full family monorepo, not this kit" }, () => {
  const p = lib.coverageProblems([...reg.filter((a) => a.key !== "grammy" && a.key !== "grammymsg"), { key: "newapp", target: "http://127.0.0.1:9999" }]);
  assert.ok(p.some((x) => /^newapp: not in the smoke test/.test(x)));
  assert.ok(p.some((x) => /^grammy: in the smoke test but not in the hub registry/.test(x)));
  assert.ok(!p.some((x) => /^ledger/.test(x)), "SKIP entries are fine");
});

test("the real hub registry is fully covered (a new app must be added to scripts/smoke/lib.js)", () => {
  const real = require("../../../Hub/src/apps.js");
  assert.deepStrictEqual(lib.coverageProblems(real), []);
});

test("port map follows a basePath entry to its twin's copy", () => {
  assert.deepStrictEqual(lib.portMap(reg, { house: 41001, grammy: 41002 }), { 7801: 41001, 8810: 41002, 8792: 9 });
  assert.strictEqual(lib.baseKey(reg, reg[3]), "grammy");
});

test("CR-9: an app not started in this run goes to a dead port, never the live service", () => {
  assert.deepStrictEqual(lib.portMap(reg, { house: 41001 }), { 7801: 41001, 8792: 9, 8810: 9 });
});

test("what counts as a leaked file", () => {
  assert.ok(lib.looksLeaked(200, 'const x = require("fs")'));
  assert.ok(lib.looksLeaked(200, '{ "dependencies": {} }'));
  assert.ok(lib.looksLeaked(200, "API_KEY=abc123\nOTHER=1"));
  assert.ok(!lib.looksLeaked(200, "<!doctype html><title>App</title>"), "an SPA fallback page is not a leak");
  assert.ok(!lib.looksLeaked(404, 'require("x")'));
});

test("visitor helpers: what counts as refused, counts-only, and a foreign Today item (audit M12)", { skip: "checks the full family monorepo, not this kit" }, () => {
  assert.ok(lib.refusedBody(401, null) && lib.refusedBody(403, {}));
  assert.ok(lib.refusedBody(200, { allowed: false, message: "Grades are only shown to the student" }));
  assert.ok(!lib.refusedBody(200, { allowed: false, students: [{ name: "Kid" }] }), "a refusal that still carries data is not a refusal");
  assert.ok(!lib.refusedBody(200, { tasks: [] }));
  assert.ok(lib.countsOnly({ count: 3, open: 3, overdue: 0, latest: null }));
  assert.ok(lib.countsOnly({ open: 0, latest: "Nothing to do." }));
  assert.ok(!lib.countsOnly({ open: 1, who: ["Alex"] }), "a list is not a count");
  assert.ok(!lib.countsOnly({ open: 1, latest: "alex@example.com" }), "an email is not a count");
  assert.deepStrictEqual(lib.todayForeignApps({ overdue: [{ app: "aquarium" }], today: [{ app: "calendar" }], errors: [{ app: "todo" }] }), []);
  assert.deepStrictEqual(lib.todayForeignApps({ week: [{ app: "house" }, { app: "trips" }] }), ["trips"]);
  for (const k of Object.keys(lib.VISITOR_OPEN)) assert.ok(lib.APPS[k], `${k} in VISITOR_OPEN is started by the smoke test`);
  for (const k of Object.keys(lib.VISITOR_TOOLS)) assert.ok(lib.APPS[k.split(" ")[0]], `${k}: its app is started by the smoke test`);
});

test("the Picks sport the smoke test starts is a real sport with the scheduler switched off", { skip: "checks the full family monorepo, not this kit" }, () => {
  const sp = lib.SPORTS_SMOKE;
  assert.ok(sp.sport && sp.folder && sp.health);
  assert.ok(fs.existsSync(path.join(lib.ROOT, sp.folder)), "the sport's folder exists");
  assert.equal(sp.env[sp.sport.toUpperCase() + "_NO_SCHEDULER"], "1");
});
