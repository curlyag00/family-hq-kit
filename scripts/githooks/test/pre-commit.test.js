// Tests for the tracked pre-commit hook: a throwaway git repo per case, hooks pointed at scripts/githooks.
// Run: node --test scripts/githooks/test
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { findBad } = require("../check-control-chars.js");

const HOOKS = path.resolve(__dirname, "..");

function repo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hooktest-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => spawnSync("git", ["-c", "user.name=Hook Test", "-c", "user.email=hook@test.invalid", "-c", "core.autocrlf=false", ...args],
    { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  git("config", "core.hooksPath", HOOKS.replace(/\\/g, "/"));
  return { dir, git, write: (name, data) => fs.writeFileSync(path.join(dir, name), data) };
}

test("a staged added line with a backspace is refused, naming file and line", (t) => {
  const r = repo(t);
  r.write("notes.md", "line one\nsee `src\x08oard.js` here\n");
  r.git("add", "notes.md");
  const c = r.git("commit", "-q", "-m", "bad");
  assert.notStrictEqual(c.status, 0, "commit must fail");
  assert.match(c.stderr, /notes\.md:2 col \d+: backspace/);
  assert.notStrictEqual(r.git("rev-parse", "--verify", "-q", "HEAD").status, 0, "nothing was committed");
});

test("bell, vertical tab, form feed and a mid-line CR are refused too", (t) => {
  for (const ch of ["\x07", "\x0b", "\x0c", "\r"]) {
    const r = repo(t);
    r.write("a.txt", `ok\nC:\\Apps${ch}ccess\n`);
    r.git("add", "a.txt");
    const c = r.git("commit", "-q", "-m", "bad");
    assert.notStrictEqual(c.status, 0, JSON.stringify(ch));
    assert.match(c.stderr, /a\.txt:2 /);
  }
});

test("a clean file commits; CRLF line ends are fine", (t) => {
  const r = repo(t);
  r.write("clean.md", "paths like `src\\board.js` written properly\r\nsecond line\r\n");
  r.git("add", "clean.md");
  const c = r.git("commit", "-q", "-m", "clean");
  assert.strictEqual(c.status, 0, c.stderr);
});

test("binary files are ignored", (t) => {
  const r = repo(t);
  r.write("img.bin", Buffer.from([0x89, 0x50, 0x00, 0x08, 0x0b, 0x0c, 0x07, 0x0d, 0x41, 0x00]));
  r.git("add", "img.bin");
  const c = r.git("commit", "-q", "-m", "binary");
  assert.strictEqual(c.status, 0, c.stderr);
});

test("only ADDED lines count: an old damaged line left alone does not block an edit elsewhere", (t) => {
  const r = repo(t);
  r.write("old.md", "old \x08 damage\nline two\n");
  r.git("add", "old.md");
  assert.strictEqual(r.git("commit", "-q", "--no-verify", "-m", "seed (test setup only)").status, 0);
  r.write("old.md", "old \x08 damage\nline two changed\n");
  r.git("add", "old.md");
  const c = r.git("commit", "-q", "-m", "edit");
  assert.strictEqual(c.status, 0, c.stderr);
});

// CR-14: forbidden files and secrets (the /deploy rules, scripts/deploy/lib.js). The fake secrets are assembled at run time so
// this file itself carries no secret-shaped line.
const FAKE_GH = "ghp" + "_" + "A1b2C3d4".repeat(5);
const FAKE_PW = "pass" + "word = \"" + "hunter2hunter2" + "\"";

test("a staged .env is refused, naming the file", (t) => {
  const r = repo(t);
  r.write(".env", "PORT=1\n");
  r.git("add", ".env");
  const c = r.git("commit", "-q", "-m", "env");
  assert.notStrictEqual(c.status, 0, "commit must fail");
  assert.match(c.stderr, /\.env: an \.env file/);
  assert.notStrictEqual(r.git("rev-parse", "--verify", "-q", "HEAD").status, 0, "nothing was committed");
});

test("a staged database under data/ is refused; .env.example is fine", (t) => {
  const r = repo(t);
  fs.mkdirSync(path.join(r.dir, "data"));
  r.write("data/x.db", "SQLite format 3\n");
  r.write(".env.example", "PORT=\n");
  r.git("add", "-A");
  const c = r.git("commit", "-q", "-m", "db");
  assert.notStrictEqual(c.status, 0);
  assert.match(c.stderr, /data\/x\.db: a data\/ folder/);
  assert.doesNotMatch(c.stderr, /\.env\.example/);
});

test("an added line with a key-shaped secret is refused with file and line", (t) => {
  for (const [text, what] of [[`const t = "${FAKE_GH}";`, /a GitHub token/], [FAKE_PW + ";", /a hard-coded secret/]]) {
    const r = repo(t);
    r.write("config.js", `// settings\n${text}\n`);
    r.git("add", "config.js");
    const c = r.git("commit", "-q", "-m", "secret");
    assert.notStrictEqual(c.status, 0, text);
    assert.match(c.stderr, /config\.js:2: /);
    assert.match(c.stderr, what);
  }
});

test("a secret-shaped line marked `deploy-scan: ok` commits", (t) => {
  const r = repo(t);
  r.write("config.js", `const t = "${FAKE_GH}"; // deploy-scan: ok\n`);
  r.git("add", "config.js");
  const c = r.git("commit", "-q", "-m", "marked");
  assert.strictEqual(c.status, 0, c.stderr);
});

test("a clean commit with code and notes passes all checks", (t) => {
  const r = repo(t);
  fs.mkdirSync(path.join(r.dir, "src"));
  r.write("src/app.js", "const password = process.env.APP_PASSWORD;\nmodule.exports = { password };\n");
  r.write("README.md", "Keys live in scripts\\keys\\ and are never committed.\n");
  r.git("add", "-A");
  const c = r.git("commit", "-q", "-m", "clean");
  assert.strictEqual(c.status, 0, c.stderr);
});

test("addedLines walks hunks like findBad", () => {
  const { addedLines } = require("../check-staged.js");
  const diff = ["diff --git a/x.md b/x.md", "--- a/x.md", "+++ b/x.md", "@@ -10,0 +11,2 @@", "+one", "+two\r", ""].join("\n");
  assert.deepStrictEqual(addedLines(diff), [{ file: "x.md", line: 11, text: "one" }, { file: "x.md", line: 12, text: "two" }]);
});

test("findBad reports line numbers from the hunk headers", () => {
  const diff = ["diff --git a/x.md b/x.md", "--- a/x.md", "+++ b/x.md", "@@ -10,0 +11,2 @@", "+fine", "+bad\x0cone", ""].join("\n");
  assert.deepStrictEqual(findBad(diff).map((h) => `${h.file}:${h.line}`), ["x.md:12"]);
});
