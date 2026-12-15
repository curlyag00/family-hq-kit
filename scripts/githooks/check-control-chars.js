#!/usr/bin/env node
// Pre-commit check (notes cleanup, 2026-12-02): refuse a commit whose staged ADDED lines in text files contain a control
// character that a shell made out of a backslash escape: backspace (\b), bell (\a), vertical tab (\v), form feed (\f), or a
// carriage return in the middle of a line (\r). Those turned paths like `src\board.js` into `src<BS>oard.js` in the notes
// before. A CR right before the line end (CRLF) is fine. Binary files are skipped (git reports them as "Binary files differ").
// Only added lines are checked, so an old damaged line that is merely moved or left alone never blocks a commit.
//
// Run by scripts/githooks/pre-commit (enabled with `git config core.hooksPath scripts/githooks`). Exit 0 = clean, 1 = refused.
"use strict";
const { execFileSync } = require("child_process");

const NAMES = { "\x07": "bell (\\a)", "\x08": "backspace (\\b)", "\x0b": "vertical tab (\\v)", "\x0c": "form feed (\\f)", "\r": "carriage return mid-line (\\r)" };
const BAD = /[\x07\x08\x0b\x0c]|\r(?!$)/;

function findBad(diffText) {
  const hits = [];
  let file = null;
  let line = 0;
  for (const raw of diffText.split("\n")) {
    if (raw.startsWith("diff --git ")) { file = null; continue; }
    if (raw.startsWith("+++ ")) { file = raw === "+++ /dev/null" ? null : raw.slice(6); continue; }
    if (raw.startsWith("--- ")) continue;
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (h) { line = Number(h[1]); continue; }
    if (!file) continue;
    if (raw.startsWith("+")) {
      const text = raw.slice(1);
      const m = BAD.exec(text);
      if (m) hits.push({ file, line, what: NAMES[m[0]], col: m.index + 1 });
      line++;
    } else if (raw.startsWith(" ")) {
      line++;
    }
  }
  return hits;
}

function stagedDiff(cwd) {
  return execFileSync("git", ["-c", "core.quotepath=off", "diff", "--cached", "--no-color", "--no-ext-diff", "--no-textconv",
    "--src-prefix=a/", "--dst-prefix=b/", "-U0", "--diff-filter=ACMR"], { cwd, encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });
}

if (require.main === module) {
  let hits;
  try {
    hits = findBad(stagedDiff(process.cwd()));
  } catch (e) {
    console.error(`pre-commit: control-character check could not run (${e.message}); not blocking.`);
    process.exit(0);
  }
  if (hits.length) {
    console.error("pre-commit: refused. These added lines contain a control character (usually a backslash escape a shell turned");
    console.error("into a real byte, e.g. `src\\board.js` written through a shell string). Write such text with an editor / the Edit tool:");
    for (const h of hits.slice(0, 50)) console.error(`  ${h.file}:${h.line} col ${h.col}: ${h.what}`);
    if (hits.length > 50) console.error(`  ... and ${hits.length - 50} more`);
    process.exit(1);
  }
}

module.exports = { findBad };
