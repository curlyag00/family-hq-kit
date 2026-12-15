#!/usr/bin/env node
// Pre-commit check (CR-14, 2026-12-08): everything the hook refuses, in one pass over the staged change.
//   1. control characters in added lines (check-control-chars.js, 2026-12-02);
//   2. a forbidden file being added or changed (.env, data/, a database, scripts/keys/, restic/, keys and certificates, the Plex XML);
//   3. an added line that looks like a secret (private key, GitHub / AWS / Slack / Google key, a hard-coded password or token).
// 2 and 3 are the SAME rules /deploy uses (scripts/deploy/lib.js forbiddenFiles / secretHits), so the hook and the deploy plan
// cannot disagree. A line carrying `deploy-scan: ok` is a deliberate exception, as in /deploy.
// If the deploy rules cannot be loaded (a partial checkout), only check 1 runs, with a warning; a broken check never blocks.
//
// Run by scripts/githooks/pre-commit (enabled with `git config core.hooksPath scripts/githooks`). Exit 0 = clean, 1 = refused.
"use strict";
const path = require("path");
const { execFileSync } = require("child_process");
const { findBad } = require("./check-control-chars.js");

// [{ file, line, text }] for every line the staged diff ADDS (same hunk walk as findBad).
function addedLines(diffText) {
  const out = [];
  let file = null;
  let line = 0;
  for (const raw of diffText.split("\n")) {
    if (raw.startsWith("diff --git ")) { file = null; continue; }
    if (raw.startsWith("+++ ")) { file = raw === "+++ /dev/null" ? null : raw.slice(6); continue; }
    if (raw.startsWith("--- ")) continue;
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (h) { line = Number(h[1]); continue; }
    if (!file) continue;
    if (raw.startsWith("+")) out.push({ file, line: line++, text: raw.slice(1).replace(/\r$/, "") });
    else if (raw.startsWith(" ")) line++;
  }
  return out;
}

function loadRules() {
  try {
    const lib = require(path.join(__dirname, "..", "deploy", "lib.js"));
    if (typeof lib.forbiddenFiles === "function" && typeof lib.secretHits === "function") return lib;
  } catch { /* fall through */ }
  return null;
}

// Pure: given the staged diff and the staged paths, every reason to refuse.
function review(diffText, paths, rules = loadRules()) {
  const control = findBad(diffText);
  if (!rules) return { control, forbidden: [], secrets: [], rulesMissing: true };
  const forbidden = rules.forbiddenFiles(paths.map((file) => ({ file, status: "M" })));
  const secrets = rules.secretHits(addedLines(diffText));
  return { control, forbidden, secrets, rulesMissing: false };
}

function staged(cwd) {
  const git = (args) => execFileSync("git", ["-c", "core.quotepath=off", ...args], { cwd, encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });
  const diff = git(["diff", "--cached", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", "-U0", "--diff-filter=ACMR"]);
  const paths = git(["diff", "--cached", "--name-only", "-z", "--diff-filter=ACMR"]).split("\0").filter(Boolean);
  return { diff, paths };
}

function report(r) {
  const lines = [];
  const list = (hits, fmt) => { for (const h of hits.slice(0, 50)) lines.push("  " + fmt(h)); if (hits.length > 50) lines.push(`  ... and ${hits.length - 50} more`); };
  if (r.forbidden.length) {
    lines.push("pre-commit: refused. These files must never be committed (unstage them with `git restore --staged <file>`):");
    list(r.forbidden, (h) => `${h.file}: ${h.what}`);
  }
  if (r.secrets.length) {
    lines.push("pre-commit: refused. These added lines look like a secret. Move it to .env / scripts\\keys\\ and read it from there;");
    lines.push("if the line is a deliberate fake (a test fixture), add the comment `deploy-scan: ok` to it:");
    list(r.secrets, (h) => `${h.file}:${h.line}: ${h.what}`);
  }
  if (r.control.length) {
    lines.push("pre-commit: refused. These added lines contain a control character (usually a backslash escape a shell turned");
    lines.push("into a real byte, e.g. `src\\board.js` written through a shell string). Write such text with an editor / the Edit tool:");
    list(r.control, (h) => `${h.file}:${h.line} col ${h.col}: ${h.what}`);
  }
  return lines;
}

if (require.main === module) {
  let r;
  try {
    const s = staged(process.cwd());
    r = review(s.diff, s.paths);
  } catch (e) {
    console.error(`pre-commit: checks could not run (${e.message}); not blocking.`);
    process.exit(0);
  }
  if (r.rulesMissing) console.error("pre-commit: scripts/deploy/lib.js not found; secret and forbidden-file checks skipped.");
  const out = report(r);
  if (out.length) { for (const l of out) console.error(l); process.exit(1); }
}

module.exports = { addedLines, review, report };
