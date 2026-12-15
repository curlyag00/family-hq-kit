#!/usr/bin/env node
/*
 * run.js - do the HQ PC part of /deploy for you (2026-11-07). One command instead of 60:
 *
 *   node scripts\deploy\run.js                 pull, plan against refs/deployed/main, then for every affected app: tests + its own deploy script
 *                                              + a /healthz check, the hub last (restart + health), the audit, and finally record refs/deployed/main
 *   node scripts\deploy\run.js --dry-run       print what it WOULD run, change nothing (works anywhere; pass --base <ref> where there is no refs/deployed/main)
 *   node scripts\deploy\run.js --from "Games"  resume at one app after a failure (apps before it are skipped)
 *   node scripts\deploy\run.js --only Games,Hub   just those apps
 *   node scripts\deploy\run.js --no-pull       skip `git pull --ff-only`
 *
 * It orchestrates what exists (each app's own deploy\deploy.ps1, nssm, app-audit.ps1); it adds no new way to install anything.
 * Rules it keeps: stops at the FIRST failure (red tests, a deploy script that fails, an app that does not answer /healthz) and records nothing;
 * never runs an elevated step (a first install, icacls...) - those are listed at the end for Alex; blockers in the plan stop everything;
 * needs a clean `main`. refs/deployed/main is moved only when everything ran and nothing was left for Alex.
 */
const { execSync, spawnSync } = require("child_process");
const path = require("path");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (s) => `"${String(s).replace(/"/g, '\\"')}"`;

// Everything that touches the machine goes through `deps`, so the tests can run the whole flow with a fake one.
function realDeps(root, log) {
  return {
    log,
    // run a command line in a folder (relative to the repo root); { ok, code }
    exec(cmd, cwd = ".") {
      log(`  > ${cmd}${cwd !== "." ? `   (in ${cwd})` : ""}`);
      const r = spawnSync(cmd, { cwd: path.join(root, cwd), shell: true, stdio: "inherit" });
      return { ok: r.status === 0, code: r.status };
    },
    // PowerShell script by repo-relative path
    ps1(script, args = "") { return this.exec(`powershell -NoProfile -ExecutionPolicy Bypass -File ${q(path.join(root, script))} ${args}`.trim()); },
    async health(port) {
      for (let i = 0; i < 30; i++) {
        try { const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(3000) }); if (r.ok) return true; } catch { /* not up yet */ }
        await sleep(2000);
      }
      return false;
    },
    git(args) { return execSync(`git ${args}`, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim(); },
    sleep,
  };
}

// The steps to run for one app, in order, as small plain objects.
function stepsFor(app) {
  const out = [], steps = app.steps || [];
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (s.kind === "test") {
      // an app's deploy.ps1 runs its own tests first: do not run them twice
      const next = steps.slice(i + 1).find((x) => x.kind === "deploy");
      if (next && next.script && !next.elevated) continue;
      out.push({ type: "test", cwd: s.cwd, cmd: s.cmd });
    } else if (s.kind === "deploy") {
      if (s.elevated) out.push({ type: "alex", what: s.script ? `${s.script} (elevated)` : s.command, why: s.why });
      else if (s.script) out.push({ type: "script", script: `${app.folder}/${s.script}`.replace(/\//g, "\\") });
      else if (s.command) out.push({ type: "command", cmd: s.command });
    } else if (s.kind === "install") out.push({ type: "alex", what: `${app.folder}\\deploy\\install-service.ps1 (first install, elevated)`, why: "first install" });
    // hub-restart is handled once, after the Hub itself
  }
  return out;
}

// Run the plan. Returns { ok, failed, ran, forAlex, done:[...] }. Never throws for an ordinary failure.
async function execute(plan, opts, deps) {
  const { log } = deps;
  const res = { ok: true, failed: null, forAlex: [], done: [], skipped: [] };
  if (plan.problems && plan.problems.length) { log("BLOCKED by the plan:"); plan.problems.forEach((p) => log("  - " + p.detail)); return { ...res, ok: false, failed: "plan has blockers" }; }

  let apps = plan.apps.filter((a) => !opts.only || opts.only.includes(a.name.toLowerCase()) || opts.only.includes(a.folder.toLowerCase()));
  if (opts.from) {
    const i = apps.findIndex((a) => a.name.toLowerCase() === opts.from.toLowerCase() || a.folder.toLowerCase() === opts.from.toLowerCase());
    if (i < 0) return { ...res, ok: false, failed: `--from: no app called "${opts.from}" in the plan` };
    res.skipped = apps.slice(0, i).map((a) => a.name);
    apps = apps.slice(i);
  }
  // the hub goes last (its tiles show the apps), whatever order the plan gave
  const hub = apps.filter((a) => a.folder === "Hub");
  apps = [...apps.filter((a) => a.folder !== "Hub"), ...hub];

  const fail = (what) => { res.ok = false; res.failed = what; log(`\nSTOPPED: ${what}`); return res; };

  for (const app of apps) {
    log(`\n=== ${app.name} ===`);
    for (const s of stepsFor(app)) {
      if (s.type === "alex") { res.forAlex.push(`${app.name}: ${s.what}`); log(`  (left for Alex: ${s.what})`); continue; }
      let r;
      if (s.type === "test") r = deps.exec(s.cmd, s.cwd);
      else if (s.type === "script") r = deps.ps1(s.script);
      else r = deps.exec(s.cmd);
      if (!r.ok) return fail(`${app.name}: ${s.type === "test" ? "tests failed" : "deploy failed"} (${s.cmd || s.script})`);
    }
    if (app.port && !opts.dryRun && app.folder !== "Hub") {
      const up = await deps.health(app.port);
      if (!up) return fail(`${app.name}: no answer from http://127.0.0.1:${app.port}/healthz`);
      log(`  healthz ok (port ${app.port})`);
    }
    res.done.push(app.name);
  }

  const hubInPlan = apps.some((a) => a.folder === "Hub");
  if (plan.hubRestart && (hubInPlan || !opts.only)) {
    log("\n=== restart the hub ===");
    if (!deps.exec("nssm restart FamilyHub").ok) return fail("nssm restart FamilyHub failed");
    if (!opts.dryRun && !(await deps.health(7800))) return fail("the hub does not answer /healthz after its restart");
    log("  hub healthz ok");
  }
  for (const x of plan.extraSteps || []) {
    if (opts.only || opts.from) continue;            // a partial run does not do the whole-machine extras
    if (x.kind === "test") { log(`\n=== ${x.cwd} tests ===`); if (!deps.exec(x.cmd, x.cwd).ok) return fail(`${x.cwd} tests failed`); }
    else if (x.kind === "audit-all") {
      log("\n=== app audit (all apps) ===");
      if (!deps.ps1("scripts\\app-audit.ps1").ok) return fail("app-audit.ps1 reported a problem");
    }
  }
  return res;
}

function parseArgs(argv) {
  const o = { dryRun: false, from: null, only: null, noPull: false, base: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") o.dryRun = true;
    else if (a === "--no-pull") o.noPull = true;
    else if (a === "--from") o.from = argv[++i];
    else if (a === "--only") o.only = String(argv[++i] || "").toLowerCase().split(",").map((x) => x.trim()).filter(Boolean);
    else if (a === "--base") o.base = argv[++i];
    else throw new Error(`unknown option ${a}`);
  }
  return o;
}

async function main(argv) {
  const o = parseArgs(argv);
  const { run: planRun } = require("./plan");
  const log = (m) => console.log(m);
  const root = planRun(o.base ? ["--base", o.base] : ["--since-deploy"], process.cwd()).root;
  const deps = realDeps(root, log);
  if (o.dryRun) {   // print only: nothing is executed
    deps.exec = (cmd, cwd = ".") => { log(`  would run: ${cmd}${cwd !== "." ? `   (in ${cwd})` : ""}`); return { ok: true }; };
    deps.ps1 = function (script, args = "") { return this.exec(`powershell -File ${script} ${args}`.trim()); };
  }
  if (!o.dryRun) {
    if (process.platform !== "win32") throw new Error("this runs on the HQ PC (use --dry-run elsewhere)");
    const branch = deps.git("rev-parse --abbrev-ref HEAD");
    if (branch !== "main") throw new Error(`you are on '${branch}', not main`);
    if (deps.git("status --porcelain")) throw new Error("the working tree is not clean (commit or stash first)");
    if (!o.noPull) { log("> git pull --ff-only"); if (!deps.exec("git pull --ff-only").ok) throw new Error("git pull --ff-only failed"); }
  }
  const { plan } = planRun(o.base ? ["--base", o.base] : ["--since-deploy"], root);
  log(`Plan against ${plan.base}: ${plan.apps.map((a) => a.name).join(", ") || "nothing"}`);
  const res = await execute(plan, o, deps);

  log("\n----------------------------------------");
  if (res.skipped.length) log(`Skipped (before --from): ${res.skipped.join(", ")}`);
  log(`Deployed: ${res.done.join(", ") || "none"}`);
  if (res.forAlex.length) { log("Left for Alex (elevated PowerShell):"); res.forAlex.forEach((x) => log("  - " + x)); }
  if (!res.ok) {
    log(`FAILED: ${res.failed}`);
    log(`Fix it, then continue with:  node scripts\\deploy\\run.js --no-pull --from "${res.failed.split(":")[0]}"`);
    log("refs/deployed/main was NOT moved.");
    process.exit(1);
  }
  if (o.dryRun) { log("(dry run: nothing was run or recorded)"); return; }
  if (o.only || o.from) { log("Partial run: refs/deployed/main was NOT moved. Run without --only / --from to finish and record it."); return; }
  if (res.forAlex.length) { log("Not recorded: finish the elevated steps above, then run  git update-ref refs/deployed/main HEAD"); return; }
  deps.git("update-ref --create-reflog refs/deployed/main HEAD");   // the reflog is the deploy history (Hub change failure rate)
  log("Recorded: refs/deployed/main = " + deps.git("rev-parse --short HEAD"));
  log("All done. Look at two or three apps in a browser (shared/ changes move every app).");
}

if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error("ERROR: " + e.message); process.exit(2); });
module.exports = { stepsFor, execute, parseArgs };
