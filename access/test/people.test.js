const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "people-"));
const file = path.join(tmp, "people.json");
process.env.PEOPLE_FILE = file;
const P = require("../people");

const write = (people) => { fs.writeFileSync(file, JSON.stringify({ people })); const t = new Date(Date.now() + Math.random() * 1e5); fs.utimesSync(file, t, t); };

test("levels: Alex is private and adult, Sam adult, kids neither", () => {
  write([
    { email: "Alex@x.example", name: "Alex", level: "private" },
    { email: "sam@x.example", name: "Sam", level: "adult" },
    { email: "kid@x.example", name: "Kid", level: "kid" },
  ]);
  assert.deepStrictEqual(P.emails("private"), ["alex@x.example"]);
  assert.deepStrictEqual(P.emails("adults"), ["alex@x.example", "sam@x.example"]);
  assert.deepStrictEqual(P.emails("everyone"), ["alex@x.example", "sam@x.example", "kid@x.example"]);
  assert.strictEqual(P.nameOf(" KID@x.example "), "Kid");
  assert.strictEqual(P.nameOf("stranger@x.example"), null);
  assert.strictEqual(P.nameOf(""), null);
});

test("changes are picked up without a restart", () => {
  write([{ email: "alex@x.example", name: "Alex", level: "private" }]);
  assert.deepStrictEqual(P.emails("everyone"), ["alex@x.example"]);
  write([{ email: "alex@x.example", name: "Alex", level: "private" }, { email: "new@x.example", name: "New", level: "kid" }]);
  assert.strictEqual(P.nameOf("new@x.example"), "New");
});

test("bad entries are skipped, a broken or privateless file keeps the last good copy", () => {
  write([{ email: "alex@x.example", name: "Alex", level: "private" }, { email: "nope", name: "X", level: "kid" }, { email: "a@x.example", name: "A", level: "king" }, { email: "alex@x.example", name: "Dup", level: "kid" }]);
  assert.deepStrictEqual(P.emails("everyone"), ["alex@x.example"]);
  assert.strictEqual(P.nameOf("alex@x.example"), "Alex", "first entry wins");
  fs.writeFileSync(file, "{ not json"); const t = new Date(Date.now() + 5e6); fs.utimesSync(file, t, t);
  assert.deepStrictEqual(P.emails("private"), ["alex@x.example"], "broken file: last good copy");
  write([{ email: "kid@x.example", name: "Kid", level: "kid" }]);
  assert.deepStrictEqual(P.emails("private"), ["alex@x.example"], "nobody private: ignored");
});

test("extended family: a separate list, never in people(), found only by findAny", () => {
  fs.writeFileSync(file, JSON.stringify({
    people: [{ email: "alex@x.example", name: "Alex", level: "private" }, { email: "kid@x.example", name: "Kid", level: "kid" }],
    extended: [{ email: "Bro@Y.example", name: "Theo" }, { email: "kid@x.example", name: "Not twice" }, { email: "bad", name: "X" }, { email: "nobody@y.example", name: "" }],
  }));
  const t = new Date(Date.now() + 9e6); fs.utimesSync(file, t, t);
  assert.deepStrictEqual(P.people().map((p) => p.email), ["alex@x.example", "kid@x.example"], "people() is the household only");
  assert.deepStrictEqual(P.emails("everyone"), ["alex@x.example", "kid@x.example"]);
  assert.strictEqual(P.find("bro@y.example"), null, "find() does not know them");
  assert.strictEqual(P.nameOf("bro@y.example"), null);
  const b = P.findAny(" BRO@y.example ");
  assert.deepStrictEqual({ ...b }, { email: "bro@y.example", name: "Theo", level: "extended", private: false, adult: false, kid: false, extended: true });
  assert.strictEqual(P.nameOfAny("kid@x.example"), "Kid", "someone in both lists is the household person");
  assert.strictEqual(P.findAny("kid@x.example").level, "kid");
  assert.deepStrictEqual(P.extended().map((p) => p.email), ["bro@y.example"], "bad and duplicate entries skipped");
  assert.strictEqual(P.findAny("stranger@y.example"), null);
});

test("the committed file is valid and has Alex private, Sam an adult and the three kids", () => {
  delete process.env.PEOPLE_FILE;
  const real = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "people.json"), "utf8")).people;
  assert.deepStrictEqual(real.map((p) => p.level), ["private", "adult", "kid", "kid", "kid"]);
  assert.deepStrictEqual(real.filter((p) => p.level === "kid").map((p) => p.name).sort(), ["Lily", "Max", "Zoe"]);
  assert.ok(real.every((p) => p.email === p.email.toLowerCase()));
  const ext = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "people.json"), "utf8")).extended;
  assert.ok(Array.isArray(ext), "the extended list exists (it may be empty)");
  assert.ok(ext.every((p) => p.email === p.email.toLowerCase() && p.name && !real.some((r) => r.email === p.email)));
  process.env.PEOPLE_FILE = file;
});
