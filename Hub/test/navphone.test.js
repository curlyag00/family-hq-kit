// HB-4 (2026-11-04): which apps stay in the phone top bar. Pure logic in shared\nav.js (famPhoneSet); the bar itself was checked in headless Chrome.
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { famArrange, famPhoneSet } = require(path.join(__dirname, "..", "..", "shared", "nav.js"));

const app = (key) => ["/" + key + "/", key, "x", "gold", "#fff", false, key];
const LIST = ["hub", "house", "trips", "todo", "games", "chores", "recipes", "run", "grades"].map(app);

test("phone row: Hub, the page you are on, then the first pinned apps, leaving a slot for More", () => {
  const s = famPhoneSet(LIST, "grades", 6);
  assert.deepStrictEqual([...s], ["hub", "grades", "house", "trips", "todo"]);   // 5 + More = 6
});

test("on the hub itself the pinned apps get the extra slot", () => {
  assert.deepStrictEqual([...famPhoneSet(LIST, "hub", 6)], ["hub", "house", "trips", "todo", "games"]);
});

test("the person's own order decides the pins (Arrange apps), and a hidden app never is one", () => {
  const arranged = famArrange(LIST, { order: ["recipes", "trips"], hidden: ["house"] }, "todo");
  assert.deepStrictEqual([...famPhoneSet(arranged, "todo", 6)], ["hub", "todo", "recipes", "trips", "games"]);
});

test("a viewer with six apps or fewer gets them all and no More", () => {
  const few = ["hub", "todo", "games", "chores"].map(app);
  const s = famPhoneSet(few, "todo", 6);
  assert.strictEqual(s.size, few.length);
});

test("the current app is kept even if it is far down the list or the viewer cannot pin it", () => {
  assert.ok(famPhoneSet(LIST, "run", 6).has("run"));
  assert.ok(!famPhoneSet(LIST, "ledger", 6).has("ledger"), "an app not in their list is never added");
});
