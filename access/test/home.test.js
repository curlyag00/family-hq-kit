const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "home-test-"));
const file = path.join(dir, "home.json");
process.env.HOME_FILE = file;
const home = require("../home");

test("a missing file gives the built-in default", () => {
  const h = home.get();
  assert.strictEqual(typeof h.lat, "number");
  assert.strictEqual(h.timezone, "America/Chicago");
});

test("coordinates are rounded to 3 decimals, label trimmed, no extra fields leak", () => {
  fs.writeFileSync(file, JSON.stringify({ lat: 32.93437, lng: -97.22891, timezone: "America/Denver", label: "  Test  ", street: "1 Main St" }));
  assert.deepStrictEqual(home.get(), { lat: 32.934, lng: -97.229, timezone: "America/Denver", label: "Test" });
});

test("a broken edit keeps the last good copy", () => {
  fs.writeFileSync(file, JSON.stringify({ lat: 33.5, lng: -96.5, timezone: "America/Chicago", label: "A" }));
  const good = home.get();
  assert.strictEqual(good.lat, 33.5);
  fs.writeFileSync(file, "{ not json");
  assert.deepStrictEqual(home.get(), good);
  fs.writeFileSync(file, JSON.stringify({ lat: 999, lng: 0 }));
  assert.deepStrictEqual(home.get(), good, "out-of-range coordinates are ignored");
});

test("the real home.json parses", () => {
  delete process.env.HOME_FILE;
  const real = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "home.json"), "utf8"));
  assert.ok(Number.isFinite(real.lat) && Number.isFinite(real.lng));
  assert.ok(!("street" in real) && !("address" in real));
  process.env.HOME_FILE = file;
});
