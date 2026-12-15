// Bottom bar on phones (2026-12-09): which tabs show where, and the badges on Alerts / Apps. The DOM part is checked headless
// (_scratch/bottom-bar/check.js); these are the plain rules in nav.js. Run: node --test shared\test\*.test.js
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { famBarTabs, famBarBadges } = require(path.join(__dirname, "..", "nav.js"));
const ids = (t) => t.map((x) => x.id + (x.key ? ":" + x.key : "") + (x.current ? "*" : ""));

test("on Family HQ's home page: Home (current) · Apps · Alerts · More, no app tab", () => {
  assert.deepStrictEqual(ids(famBarTabs("hub", "/", true)), ["home*", "apps", "alerts", "more"]);
});

test("in an app: Home · the app (current) · Apps · Alerts · More", () => {
  assert.deepStrictEqual(ids(famBarTabs("house", "/house/", true)), ["home", "app:house*", "apps", "alerts", "more"]);
  assert.deepStrictEqual(ids(famBarTabs("games", "", false)), ["home", "app:games*", "apps", "alerts", "more"], "on an app's own host");
});

test("on a hub page that is not an app: no app tab; Alerts is current on /notifications/", () => {
  assert.deepStrictEqual(ids(famBarTabs(undefined, "/notifications/", true)), ["home", "apps", "alerts*", "more"]);
  assert.deepStrictEqual(ids(famBarTabs(undefined, "/whatsnew/", true)), ["home", "apps", "alerts", "more"]);
});

test("extended family: an app they may open gets its tab; one they may not (here = undefined) gets none", () => {
  // nav.js finds `here` among the apps this viewer may see, so for the extended family only Games / Family Tree / Say hi can be `here`
  assert.deepStrictEqual(ids(famBarTabs("familytree", "/familytree/", true)), ["home", "app:familytree*", "apps", "alerts", "more"]);
  assert.deepStrictEqual(ids(famBarTabs(undefined, "/house/", true)), ["home", "apps", "alerts", "more"]);
});

test("no Family tab, never more than five tabs", () => {
  for (const t of [famBarTabs("hub", "/", true), famBarTabs("trips", "/trips/", true)]) {
    assert.ok(t.length <= 5);
    assert.ok(!t.some((x) => x.id === "family"));
  }
});

test("Alerts carries the unread count, red, 99+ at most; nothing when 0", () => {
  assert.deepStrictEqual(famBarBadges({ unread: 0 }), {});
  assert.strictEqual(famBarBadges({ unread: 3 }).alerts.text, "3");
  assert.strictEqual(famBarBadges({ unread: 3 }).alerts.cls, "alert-bad");
  assert.strictEqual(famBarBadges({ unread: 250 }).alerts.text, "99+");
  assert.deepStrictEqual(famBarBadges(null), {});
});

test("Apps carries Tech (red problems, amber warnings, ! when stale) and otherwise the Great deals count", () => {
  assert.deepStrictEqual([famBarBadges({ tech: { bad: 2, warn: 1 } }).apps.text, famBarBadges({ tech: { bad: 2, warn: 1 } }).apps.cls], ["2", "alert-bad"]);
  assert.deepStrictEqual([famBarBadges({ tech: { bad: 0, warn: 4 } }).apps.text, famBarBadges({ tech: { bad: 0, warn: 4 } }).apps.cls], ["4", "alert-warn"]);
  assert.strictEqual(famBarBadges({ tech: { stale: true, bad: 0, warn: 0 } }).apps.text, "!");
  assert.strictEqual(famBarBadges({ tech: { bad: 0, warn: 0 } }).apps, undefined);
  assert.strictEqual(famBarBadges({ deals: { great: 12 } }).apps.text, "9+");
  assert.strictEqual(famBarBadges({ tech: { bad: 1, warn: 0 }, deals: { great: 2 } }).apps.text, "1", "Tech wins");
});
