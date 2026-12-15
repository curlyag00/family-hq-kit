#!/usr/bin/env node
/*
 * plan.js - what would deploying this change involve? (the /deploy skill's first step; READ ONLY, deploys nothing.)
 *
 *   node scripts/deploy/plan.js                    summary against origin/main (committed + uncommitted + new files)
 *   node scripts/deploy/plan.js --since-deploy     against refs/deployed/main, the last thing deployed on this machine
 *   node scripts/deploy/plan.js --base <ref>       against any ref
 *   node scripts/deploy/plan.js --checklist        the HQ PC hand-off as markdown
 *   node scripts/deploy/plan.js --json             the whole plan
 *   node scripts/deploy/plan.js --check            exit 1 if anything BLOCKS (a secret, a forbidden file, a missing registry line)
 */
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { buildPlan, checklist } = require("./lib");
const { swWarnings, describe: describeSw } = require("./swcheck");

function git(root, args, opts = {}) {
  try { return execFileSync("git", ["-c", "core.quotepath=false", ...args], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"], ...opts }); }
  catch (e) { if (opts.soft) return null; throw new Error(`git ${args.join(" ")}: ${(e.stderr || e.message).toString().trim()}`); }
}
const refExists = (root, ref) => git(root, ["rev-parse", "--verify", "-q", ref], { soft: true }) !== null;

function resolveBase(root, o) {
  if (o.base) return o.base;
  if (o.sinceDeploy) {
    // Silently falling back to origin/main here would compare main with itself right after a pull and report "nothing to deploy".
    if (!refExists(root, "refs/deployed/main")) throw new Error("This machine has no record of what is deployed yet (refs/deployed/main). Work out the last commit that is live, run `git update-ref refs/deployed/main <sha>`, then try again.");
    return "refs/deployed/main";
  }
  for (const r of ["origin/main", "main"]) if (refExists(root, r)) return r;
  return "HEAD~1";
}

function readChanges(root, base) {
  const changes = [];
  const seen = new Set();
  for (const line of git(root, ["diff", "--name-status", "-M", base]).split("\n").filter(Boolean)) {
    const [st, a, b] = line.split("\t");
    const file = b || a;
    changes.push({ status: st[0] === "R" ? "M" : st[0], file });
    seen.add(file);
  }
  for (const f of git(root, ["ls-files", "--others", "--exclude-standard"]).split("\n").filter(Boolean)) if (!seen.has(f)) changes.push({ status: "A", file: f });
  return changes;
}

function readAddedLines(root, base, changes) {
  const out = [];
  let file = null, n = 0;
  for (const l of git(root, ["diff", "-U0", "--no-color", base]).split("\n")) {
    if (l.startsWith("+++ ")) { file = l.slice(4).replace(/^b\//, ""); continue; }
    const h = l.match(/^@@ -\S+ \+(\d+)/);
    if (h) { n = Number(h[1]); continue; }
    if (l.startsWith("+") && !l.startsWith("+++") && file) out.push({ file, line: n++, text: l.slice(1) });
  }
  // untracked files are not in `git diff`: scan their text too (skipping anything large or binary)
  for (const c of changes.filter((c) => c.status === "A")) {
    if (out.some((x) => x.file === c.file)) continue;
    try {
      const p = path.join(root, c.file);
      if (fs.statSync(p).size > 500 * 1024) continue;
      const text = fs.readFileSync(p, "utf8");
      if (text.includes("\u0000")) continue;
      text.split(/\r?\n/).forEach((t, i) => out.push({ file: c.file, line: i + 1, text: t }));
    } catch { /* deleted or unreadable */ }
  }
  return out;
}

function run(argv, cwd = process.cwd()) {
  const o = { base: null, sinceDeploy: false, json: false, checklist: false, check: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--base") o.base = argv[++i];
    else if (a === "--since-deploy") o.sinceDeploy = true;
    else if (a === "--json") o.json = true;
    else if (a === "--checklist") o.checklist = true;
    else if (a === "--check") o.check = true;
    else throw new Error(`unknown option ${a}`);
  }
  const root = git(cwd, ["rev-parse", "--show-toplevel"]).trim();
  const base = resolveBase(root, o);
  const changes = readChanges(root, base);
  const env = process.platform === "win32" && /^[A-Za-z]:[\\/]Apps[\\/]?$/i.test(root) ? "hq-pc" : "cloud";
  const exists = (p) => fs.existsSync(path.join(root, p));
  const read = (p) => { try { return fs.readFileSync(path.join(root, p), "utf8"); } catch { return null; } };
  const plan = { base, ...buildPlan({ changes, addedLines: readAddedLines(root, base, changes), exists, read, env }) };
  plan.warnings = swWarnings(changes, { exists, read }).map(describeSw);   // OPS-11: a warning, never a blocker
  return { plan, o, root };
}

function summary(plan) {
  const out = [`Environment: ${plan.env}   Compared with: ${plan.base}`];
  if (plan.nothingToDeploy && !plan.apps.length) out.push("Nothing here needs deploying (notes, skills or docs only).");
  for (const a of plan.apps) {
    const bits = a.steps.map((s) => (s.kind === "test" ? `test (${s.cmd})` : s.kind === "install" ? "first install (elevated)" : s.kind === "deploy" ? `deploy${s.command ? `: ${s.command}` : ""} (${s.elevated ? "elevated" : "unelevated ok"})` : s.kind)).join(" -> ");
    out.push(`- ${a.name}${a.newApp ? " [NEW APP]" : ""}: ${a.because || `${a.files.length} file(s)`}${bits ? `: ${bits}` : ""}`);
  }
  for (const s of plan.extraSteps) out.push(`- extra: ${s.kind}${s.cmd ? ` (${s.cmd})` : ""}: ${s.why || s.cwd || ""}`);
  if (plan.hubRestart) out.push("- the hub must be restarted");
  if (plan.machineChange) out.push("- machine-level change: export-state afterwards");
  for (const n of plan.notes) out.push(`  note: ${n}`);
  for (const w of plan.warnings || []) out.push(`  WARNING: ${w}`);
  for (const p of plan.problems) out.push(`  BLOCKING: ${p.detail}`);
  return out.join("\n");
}

if (require.main === module) {
  try {
    const { plan, o } = run(process.argv.slice(2));
    console.log(o.json ? JSON.stringify(plan, null, 2) : o.checklist ? checklist(plan) : summary(plan));
    if (o.check && plan.problems.length) process.exit(1);
  } catch (e) { console.error("ERROR: " + e.message); process.exit(2); }
}

module.exports = { run, summary, resolveBase, readChanges, readAddedLines };
