#!/usr/bin/env node
// Test report for app deploys (CR-15, 2026-12-08): a failed deploy says WHICH test failed and WHY the first time.
//
// Two parts in one file:
//  1. A node:test reporter (the default export): writes one JSON line per finished test (name, file, line, ms, nesting, error).
//     deploy.ps1 adds it through NODE_OPTIONS next to the usual TAP output, so `npm test` and package.json stay as they are:
//       --test-reporter=tap --test-reporter-destination=stdout --test-reporter=<this file> --test-reporter-destination=<events file>
//  2. A CLI that reads that events file and prints each failing test (name, file:line, its error block) and the five slowest
//     test files:   node scripts\deploy\test-report.js <events file> [--slowest N]
// The full TAP output is saved by deploy.ps1 to logs\deploy-test.log.
"use strict";
const fs = require("fs");
const path = require("path");

const fileOf = (f) => (f ? String(f).replace(/^file:\/\/\/?/, "") : "");

async function* reporter(source) {
  for await (const ev of source) {
    if (ev.type !== "test:pass" && ev.type !== "test:fail") continue;
    const d = ev.data || {};
    const det = d.details || {};
    const err = det.error;
    let message = "";
    if (err) {
      const inner = err.cause && err.cause !== err ? err.cause : err;
      message = String((inner && (inner.message || inner)) || "");
      if (inner && inner.code === "ERR_ASSERTION" && "expected" in inner && !/!==|deepStrictEqual|Expected values/.test(message)) {
        try { message += `\nexpected: ${JSON.stringify(inner.expected)}\nactual:   ${JSON.stringify(inner.actual)}`; } catch { /* circular */ }
      }
    }
    const suite = det.type === "suite";
    // A suite (describe) that failed only because a test inside it failed adds nothing: skip it.
    const subtestsOnly = err && (err.failureType === "subtestsFailed" || (err.cause && err.cause.failureType === "subtestsFailed") || /subtests? failed$/.test(message));
    yield JSON.stringify({
      ok: ev.type === "test:pass", name: d.name, file: fileOf(d.file), line: d.line || 0, nesting: d.nesting || 0,
      ms: Math.round(det.duration_ms || 0), suite, skip: !!(d.skip || d.todo), message: subtestsOnly ? "" : message, subtestsOnly: !!subtestsOnly,
    }) + "\n";
  }
}

// events: parsed lines. Returns { failures: [{name, file, line, message}], slowest: [{file, ms, tests}], pass, fail }.
function summarize(events, { root = process.cwd(), slowest = 5 } = {}) {
  const rel = (f) => (f ? path.relative(root, f) || f : "(unknown file)");
  const failures = events.filter((e) => !e.ok && !e.subtestsOnly && !e.skip).map((e) => ({ name: e.name, file: rel(e.file), line: e.line, message: e.message }));
  const perFile = new Map();
  for (const e of events) {
    if (e.nesting !== 0) continue;               // top-level tests and suites hold their children's time
    const k = rel(e.file);
    const v = perFile.get(k) || { file: k, ms: 0, tests: 0 };
    v.ms += e.ms; v.tests++;
    perFile.set(k, v);
  }
  const slow = [...perFile.values()].sort((a, b) => b.ms - a.ms).slice(0, slowest);
  const leaves = events.filter((e) => !e.suite);
  return { failures, slowest: slow, pass: leaves.filter((e) => e.ok).length, fail: leaves.filter((e) => !e.ok && !e.skip).length };
}

function readEvents(file) {
  let text = "";
  try { text = fs.readFileSync(file, "utf8"); } catch { return []; }
  return text.split(/\r?\n/).filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
}

function format(s) {
  const out = [];
  if (s.failures.length) {
    out.push(`${s.failures.length} failing test${s.failures.length === 1 ? "" : "s"}:`);
    for (const f of s.failures.slice(0, 20)) {
      out.push(`  x ${f.name}`);
      out.push(`    ${f.file}${f.line ? ":" + f.line : ""}`);
      for (const l of String(f.message || "(no error message)").split(/\r?\n/).filter((l) => l.trim()).slice(0, 12)) out.push(`      ${l}`);
    }
    if (s.failures.length > 20) out.push(`  ... and ${s.failures.length - 20} more (see the log)`);
  }
  if (s.slowest.length) {
    out.push("Slowest test files:");
    for (const f of s.slowest) out.push(`  ${(f.ms / 1000).toFixed(1).padStart(6)} s  ${f.file}`);
  }
  return out;
}

if (require.main === module) {
  const file = process.argv[2];
  if (!file) { console.error("usage: node test-report.js <events file> [--slowest N]"); process.exit(2); }
  const i = process.argv.indexOf("--slowest");
  const s = summarize(readEvents(file), { slowest: i > 0 ? Number(process.argv[i + 1]) || 5 : 5 });
  for (const l of format(s)) console.log(l);
}

module.exports = reporter;
module.exports.default = reporter;
module.exports.summarize = summarize;
module.exports.readEvents = readEvents;
module.exports.format = format;
