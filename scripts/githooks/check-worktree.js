#!/usr/bin/env node
// Claude Code PostToolUse hook (2026-12-06): the same control-character check as the pre-commit hook, run right after every
// Bash / PowerShell command, over the UNCOMMITTED changes (working tree + index vs HEAD, tracked files only). A backslash escape
// that a shell or a script string turned into a real byte (`\v` in a Python string became a vertical tab in health-collect.ps1)
// is reported back to Claude in the same turn, instead of at commit time. Exit 2 = found (stderr goes to Claude), 0 = clean.
// It never blocks anything else: if git or the diff fails it exits 0. Wired in .claude/settings.json (hooks.PostToolUse).
"use strict";
const { execFileSync } = require("child_process");
const path = require("path");
const { findBad } = require("./check-control-chars");

const root = path.resolve(__dirname, "..", "..");
let hits;
try {
  const diff = execFileSync("git", ["-c", "core.quotepath=off", "diff", "HEAD", "--no-color", "--no-ext-diff", "--no-textconv",
    "--src-prefix=a/", "--dst-prefix=b/", "-U0", "--diff-filter=ACMR"], { cwd: root, encoding: "utf8", maxBuffer: 512 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
  hits = findBad(diff);
} catch (e) {
  process.exit(0);
}
if (hits.length) {
  console.error("Control character in an uncommitted change: a backslash escape became a real byte (e.g. `\\v` in a Python or");
  console.error("shell string). Fix these lines now with the Edit tool (it takes text literally), then carry on:");
  for (const h of hits.slice(0, 20)) console.error(`  ${h.file}:${h.line} col ${h.col}: ${h.what}`);
  if (hits.length > 20) console.error(`  ... and ${hits.length - 20} more`);
  process.exit(2);
}
