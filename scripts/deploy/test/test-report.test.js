// test-report.js (CR-15): the deploy test summary names failing tests with file, line and error, and the slowest files.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const R = require("../test-report.js");

test("summarize: real failures only, suites that failed through a child skipped, slowest files by top-level time", () => {
  const root = path.join("C:", "app");
  const f = (n) => path.join(root, "test", n);
  const ev = [
    { ok: true, name: "a1", file: f("a.test.js"), line: 3, nesting: 0, ms: 100, suite: false },
    { ok: false, name: "inner", file: f("b.test.js"), line: 9, nesting: 1, ms: 5, suite: false, message: "boom\n1 !== 2" },
    { ok: false, name: "group", file: f("b.test.js"), line: 7, nesting: 0, ms: 900, suite: true, subtestsOnly: true },
    { ok: true, name: "c1", file: f("c.test.js"), line: 1, nesting: 0, ms: 400, suite: false },
    { ok: false, name: "skipped", file: f("c.test.js"), line: 2, nesting: 0, ms: 0, suite: false, skip: true },
  ];
  const s = R.summarize(ev, { root, slowest: 2 });
  assert.deepStrictEqual(s.failures, [{ name: "inner", file: path.join("test", "b.test.js"), line: 9, message: "boom\n1 !== 2" }]);
  assert.deepStrictEqual(s.slowest.map((x) => [x.file, x.ms]), [[path.join("test", "b.test.js"), 900], [path.join("test", "c.test.js"), 400]]);
  assert.strictEqual(s.fail, 1);
  const text = R.format(s).join("\n");
  assert.match(text, /x inner\n\s+test[\\/]b\.test\.js:9\n\s+boom\n\s+1 !== 2/);
  assert.match(text, /Slowest test files:/);
});

test("the reporter records a real failing node:test run (name, file, line, message)", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "testreport-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "test"));
  fs.writeFileSync(path.join(dir, "test", "x.test.js"),
    "const t=require('node:test');const a=require('node:assert');\nt('fine',()=>{});\nt.describe('g',()=>{t('bad',()=>{a.strictEqual(1,2,'one is not two')})});\n");
  const events = path.join(dir, "ev.jsonl");
  const url = "file:///" + path.resolve(__dirname, "..", "test-report.js").replace(/\\/g, "/");
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;   // a nested run must not report to this one
  const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "--test-reporter-destination=stdout",
    `--test-reporter=${url}`, `--test-reporter-destination=${events}`, "test/x.test.js"], { cwd: dir, encoding: "utf8", env });
  assert.ok(fs.existsSync(events), r.stderr || r.stdout);
  assert.notStrictEqual(r.status, 0);
  const s = R.summarize(R.readEvents(events), { root: dir });
  assert.strictEqual(s.failures.length, 1);
  assert.strictEqual(s.failures[0].name, "bad");
  assert.strictEqual(s.failures[0].file, path.join("test", "x.test.js"));
  assert.strictEqual(s.failures[0].line, 3);
  assert.match(s.failures[0].message, /one is not two/);
  assert.strictEqual(s.pass, 1);
});
