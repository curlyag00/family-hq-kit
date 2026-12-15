// phonecheck.js: the parts that need no browser (page list, colour sums, scores, the report and its before / after).
const test = require("node:test");
const assert = require("node:assert");
const pc = require("../phonecheck");

const REGISTRY = [
  { key: "house", name: "House" },
  { key: "recomp", name: "Recomp" },
  { key: "scrutiny", name: "Scrutiny", basePath: "/scrutiny" },
  { key: "games", name: "Games" },
];

test("apps to check: skipped apps left out, a base-path app starts at its base path, --only narrows", () => {
  const apps = pc.appsToCheck(REGISTRY, { skip: { recomp: "PIN" } });
  assert.deepStrictEqual(apps.map((a) => a.start), ["/house/", "/scrutiny/", "/games/"]);
  assert.deepStrictEqual(pc.appsToCheck(REGISTRY, { only: ["games"] }).map((a) => a.key), ["games"]);
});

test("main pages: start page first, same-app links in page order, no API, downloads, other apps or TV party pages, capped", () => {
  const hrefs = ["#top", "settings.html", "/house/tasks?x=1", "/house/api/due", "/house/export.csv", "/trips/", "https://example.com/house/x",
    "/house/settings.html", "/house/tasks?x=1", "/house/more"];
  assert.deepStrictEqual(pc.mainPages("/house/", hrefs, 4), ["/house/", "/house/settings.html", "/house/tasks?x=1", "/house/more"]);
  assert.deepStrictEqual(pc.mainPages("/house/", hrefs, 2), ["/house/", "/house/settings.html"]);
  assert.deepStrictEqual(pc.mainPages("/games/", ["/games/party/tv.html", "party/join", "/games/tv", "/games/pair.html", "gamelist.html"], 9),
    ["/games/", "/games/gamelist.html"]);
});

test("colours: rgb, rgba, slash alpha, hex and transparent", () => {
  assert.deepStrictEqual(pc.parseColor("rgb(10, 20, 30)"), [10, 20, 30, 1]);
  assert.deepStrictEqual(pc.parseColor("rgba(10, 20, 30, 0.5)"), [10, 20, 30, 0.5]);
  assert.deepStrictEqual(pc.parseColor("rgb(10 20 30 / 25%)"), [10, 20, 30, 0.25]);
  assert.deepStrictEqual(pc.parseColor("#fff"), [255, 255, 255, 1]);
  assert.deepStrictEqual(pc.parseColor("#0b1220"), [11, 18, 32, 1]);
  assert.deepStrictEqual(pc.parseColor("transparent"), [0, 0, 0, 0]);
  assert.strictEqual(pc.parseColor("oklch(0.5 0.1 200)"), null);
});

test("contrast: the WCAG 2 sums (black on white 21:1, #767676 on white is the 4.5:1 line), blending and the large-text rule", () => {
  assert.strictEqual(pc.contrastRatio([0, 0, 0], [255, 255, 255]).toFixed(1), "21.0");
  assert.strictEqual(pc.contrastRatio([255, 255, 255], [255, 255, 255]), 1);
  assert.ok(pc.contrastRatio([118, 118, 118], [255, 255, 255]) >= 4.5);
  assert.ok(pc.contrastRatio([119, 119, 119], [255, 255, 255]) < 4.5);
  assert.deepStrictEqual(pc.blend([0, 0, 0, 0.5], [255, 255, 255]), [128, 128, 128]);
  assert.strictEqual(pc.contrastNeeded(16, "400"), 4.5);
  assert.strictEqual(pc.contrastNeeded(24, "400"), 3);
  assert.strictEqual(pc.contrastNeeded(19, "700"), 3);
  assert.strictEqual(pc.contrastNeeded(19, "400"), 4.5);
});

const clean = (over = {}) => ({ app: "house", name: "House", path: "/house/", profile: "390x760 light", width: 390, sideways: 0, cutOff: [], underBar: [],
  smallTaps: [], contrast: [], console: [], bytes: 200 * 1024, loadMs: 400, ...over });

test("score: a clean page is 0; each finding adds its weight; caps stop one noisy page from swamping the ranking", () => {
  assert.strictEqual(pc.scorePage(clean()), 0);
  assert.strictEqual(pc.scorePage(clean({ sideways: 420 })), 5);
  assert.strictEqual(pc.scorePage(clean({ underBar: ["button \"Save\""] })), 4);
  assert.strictEqual(pc.scorePage(clean({ smallTaps: Array(25).fill("a") })), 10);
  assert.strictEqual(pc.scorePage(clean({ contrast: ["x", "y"], console: ["boom"] })), 7);
  assert.strictEqual(pc.scorePage(clean({ bytes: 2 * 1024 * 1024, loadMs: 4000 })), 4);
  assert.strictEqual(pc.scorePage(clean({ failed: "403" })), 20);
});

test("rank: worst app first, ties by name", () => {
  const r = pc.rank([
    clean({ app: "trips", name: "Trips", sideways: 500 }),
    clean(),
    clean({ app: "todo", name: "To-do", sideways: 500 }),
    clean({ app: "house", path: "/house/tasks", smallTaps: ["a"] }),
  ]);
  assert.deepStrictEqual(r.map((e) => [e.app, e.score, e.pages]), [["todo", 5, 1], ["trips", 5, 1], ["house", 1, 2]]);
});

test("report: worst first, before / after from the last report, each finding in words, and the scores for next time", () => {
  const first = pc.report([clean({ sideways: 480, smallTaps: ["button.x \"Add\" 32x32"] }), clean({ app: "trips", name: "Trips" })], { at: "2026-12-11T08:00:00Z" });
  assert.match(first, /\| House \| 6 \| new \| 1 \| 1 \| 0 \| 0 \| 1 \|/);
  assert.match(first, /scrolls sideways: the page is 480 px wide on a 390 px screen/);
  assert.match(first, /1 tap target under 40 px: button\.x "Add" 32x32/);
  assert.match(first, /## Trips\n\nNothing found\./);
  assert.deepStrictEqual(pc.previousScores(first), { house: 6, trips: 0 });
  assert.ok(first.indexOf("| House |") < first.indexOf("| Trips |"), "worst first");

  const second = pc.report([clean(), clean({ app: "games", name: "Games", console: ["TypeError: x is undefined"] })], { previous: pc.previousScores(first), at: "2026-12-12T08:00:00Z" });
  assert.match(second, /\| House \| 0 \| 6 \|/);
  assert.match(second, /\| Games \| 3 \| new \|/);
  assert.match(second, /Not checked this run \(last score in brackets\): trips \(0\)\./);
  assert.deepStrictEqual(pc.previousScores("no data here"), {});
});

test("report: a page that did not load says why", () => {
  const md = pc.report([clean({ failed: "403" })]);
  assert.match(md, /`\/house\/` at 390x760 light: did not load: 403\./);
  assert.match(md, /\| House \| 20 \| new \| 1 \(1 failed\)/);
});

test("the in-page probe is one self-contained expression (it compiles; the colour sums travel with it)", () => {
  for (const builtIn of [true, false]) {
    const src = pc.probeSource(builtIn);
    assert.doesNotThrow(() => new Function(`return ${src}`));
    for (const fn of ["function parseColor", "function contrastRatio", "function blend", "function contrastNeeded", "function probe"]) assert.ok(src.includes(fn), fn);
  }
});

test("phone screens: 390x760 light and 360x640 dark", () => {
  assert.deepStrictEqual(pc.PROFILES.map((p) => [p.width, p.height, p.theme]), [[390, 760, "light"], [360, 640, "dark"]]);
});
