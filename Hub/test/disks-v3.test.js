// Visual polish v3 (2026-12-05): Disk health's headline card and drive tiles (public/disks/v3.js).
const test = require("node:test");
const assert = require("node:assert");
const V = require("../public/disks/v3");

const NOW = Date.parse("2026-12-05T20:00:00Z");
const fresh = "2026-12-05T16:00:00Z";

test("headline: failing, then a look, then stale, then hot, else all healthy", () => {
  const ok = { status: 0, temp: 40, checked: fresh };
  assert.deepStrictEqual(V.headline([ok, ok], NOW), { title: "All 2 drives healthy", line: "", tone: "good", healthy: 2, total: 2, pct: 100 });
  const f = V.headline([ok, { status: 1, checked: fresh }, { status: 2, checked: fresh }], NOW);
  assert.strictEqual(f.title, "1 drive is failing"); assert.strictEqual(f.tone, "bad"); assert.strictEqual(f.healthy, 1); assert.strictEqual(f.pct, 33);
  assert.strictEqual(V.headline([ok, { status: 2 }, { status: 2 }], NOW).title, "2 drives need a look");
  assert.strictEqual(V.headline([{ status: 0, checked: "2026-12-05T01:00:00Z" }], NOW).title, "No fresh readings");
  const h = V.headline([ok, { status: 0, temp: 57, checked: fresh }], NOW);
  assert.strictEqual(h.title, "1 drive runs hot"); assert.strictEqual(h.tone, "warn"); assert.strictEqual(h.healthy, 2);
  assert.strictEqual(V.headline([], NOW).title, "No drives yet");
});

test("temperature limits match the push: hard drives warm at 50, hot at 53; SSDs warm at 65, hot at 70", () => {
  assert.strictEqual(V.heat(49, 7200), ""); assert.strictEqual(V.heat(50, 7200), "warm"); assert.strictEqual(V.heat(53, 7200), "hot");
  assert.strictEqual(V.heat(50), "warm");   // unknown type counts as a hard drive
  assert.strictEqual(V.heat(60, 0), ""); assert.strictEqual(V.heat(65, 0), "warm"); assert.strictEqual(V.heat(70, 0), "hot");
  const ok = { status: 0, temp: 40, rpm: 7200, checked: fresh };
  const w = V.headline([ok, { status: 0, temp: 50, rpm: 7200, checked: fresh }, { status: 0, temp: 51, rpm: 7200, checked: fresh }], NOW);
  assert.strictEqual(w.title, "2 drives are warm"); assert.strictEqual(w.tone, "warn"); assert.strictEqual(w.healthy, 3);
  assert.strictEqual(V.headline([ok, { status: 0, temp: 55, rpm: 0, checked: fresh }], NOW).title, "All 2 drives healthy");
  assert.deepStrictEqual(V.pill(0, 50, 7200), { text: "Warm 50°", cls: "warn" });
  assert.deepStrictEqual(V.pill(0, 50, 0), { text: "Healthy", cls: "good" });
});

test("pill and look", () => {
  assert.deepStrictEqual(V.pill(1, 40), { text: "Failing", cls: "warn" });
  assert.deepStrictEqual(V.pill(2, 40), { text: "Watch it", cls: "warn" });
  assert.deepStrictEqual(V.pill(0, 56), { text: "Hot 56°", cls: "warn" });
  assert.deepStrictEqual(V.pill(0, 48), { text: "Healthy", cls: "good" });
  assert.deepStrictEqual(V.look("NVMe", 0), ["purple", "⚡", "NVMe SSD"]);
  assert.deepStrictEqual(V.look("ATA", 7200), ["sky", "💽", "hard drive"]);
  assert.deepStrictEqual(V.look("ATA", 0), ["mint", "💾", "SSD"]);
});
