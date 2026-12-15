const test = require("node:test");
const assert = require("node:assert");
const { swWarnings, describe } = require("../swcheck");

const mk = (files) => ({ exists: (p) => p in files, read: (p) => files[p] ?? null });
const ch = (...f) => f.map((file) => ({ status: "M", file }));

test("public changed, sw.js not: warn", () => {
  const w = swWarnings(ch("Trips/public/app.js", "Trips/public/styles.css"), mk({ "Trips/public/sw.js": "const CACHE='trips-v7';" }));
  assert.deepStrictEqual(w, [{ folder: "Trips", files: ["app.js", "styles.css"], more: 0 }]);
  assert.match(describe(w[0]), /Trips: public\/ changed \(app.js, styles.css\) but public\/sw.js did not/);
});
test("sw.js changed too: fine", () => {
  assert.deepStrictEqual(swWarnings(ch("Trips/public/app.js", "Trips/public/sw.js"), mk({ "Trips/public/sw.js": "x" })), []);
});
test("a change only to sw.js, or outside public/, is fine", () => {
  assert.deepStrictEqual(swWarnings(ch("Trips/public/sw.js", "Trips/src/server.js"), mk({ "Trips/public/sw.js": "x" })), []);
});
test("exempt: no sw.js file (dynamic family-core worker) and a content-hash sw.js", () => {
  assert.deepStrictEqual(swWarnings(ch("Chores/public/app.js"), mk({})), []);
  assert.deepStrictEqual(swWarnings(ch("Chores/public/app.js"), mk({ "Chores/public/sw.js": "// built-from: abc123\n" })), []);
});
test("several apps, long lists are trimmed, windows paths are accepted", () => {
  const files = { "A/public/sw.js": "x", "B/public/sw.js": "x" };
  const many = Array.from({ length: 8 }, (_, i) => `A/public/f${i}.js`);
  const w = swWarnings(ch(...many, "B\\public\\app.js"), mk(files));
  assert.deepStrictEqual(w.map((x) => [x.folder, x.files.length, x.more]), [["A", 5, 3], ["B", 1, 0]]);
});
