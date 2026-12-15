#!/usr/bin/env node
/*
 * units.js - run every app's own unit tests, one after another, and write Hub\data\unit-tests.json (audit M4, 2026-11-12).
 * Why: an app's tests only ran when someone deployed THAT app, so a change to shared code (family-core, access, shared\) could
 * break an app nobody touched. Called at the end of nightly.ps1 (task SmokeTest), so there is no new task.
 *
 * Suites: every top-level folder whose package.json has a "test" script, plus access\, scripts\deploy, scripts\new-app,
 * scripts\smoke, scripts\nightly-fix and scripts\githooks (node --test over their test\ folder), plus (CR-13, 2026-12-07) the Python apps' pytest
 * suites with the deploy plan's command (scripts\deploy\lib.js testCommand; Ledger on a throwaway LEDGER_DB). A folder whose package.json lists dependencies but has no node_modules
 * is listed as skipped (never `npm ci` in a live app folder). HUB_PUSH=off so no test can buzz a phone. 180 s per suite; on a
 * timeout the whole process tree is killed (taskkill /T), not just the shell.
 *
 *   node scripts\smoke\units.js            run all, print one line each, write the JSON, exit 1 if any failed
 *   node scripts\smoke\units.js --only Hub,access   just those (the JSON is still written)
 *   node scripts\smoke\units.js --only Hub --merge  just those, updating their lines in the existing JSON (nightly fixer)
 *   UNIT_TESTS_FILE=...                   write somewhere else (tests)
 */
const fs = require("fs");
const path = require("path");
const { spawn, spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const OUT = process.env.UNIT_TESTS_FILE || path.join(ROOT, "Hub", "data", "unit-tests.json");
const LIMIT_MS = Number(process.env.UNIT_TEST_LIMIT_MS) || 180e3;
const EXTRA = ["access", "scripts/deploy", "scripts/new-app", "scripts/smoke", "scripts/nightly-fix", "scripts/githooks", "scripts/desktop-gpu"];   // nightly-fix: the grant checker (CR-12); githooks: the pre-commit checks (CR-14); desktop-gpu: the GPU worker and its setup (2026-12-14)
const { testCommand } = require("../deploy/lib");
// CR-13 (2026-12-07): Python suites need extra settings so they can never touch live data. Ledger: a throwaway database folder (LEDGER_DB;
// app startup runs init_db on it) and no password. "@tmp" = a temp folder made for the run and deleted afterwards.
const PY_ENV = { Ledger: { LEDGER_DB: "@tmp/ledger.db", LEDGER_PASSWORD: "" } };

function suites(root = ROOT) {
  const list = [];
  const exists = (p) => fs.existsSync(path.join(root, p));
  const read = (p) => { try { return fs.readFileSync(path.join(root, p), "utf8"); } catch { return null; } };
  for (const d of fs.readdirSync(root, { withFileTypes: true })) {
    if (!d.isDirectory() || d.name.startsWith(".") || d.name.startsWith("_")) continue;
    const pj = path.join(root, d.name, "package.json");
    let j = null; try { j = JSON.parse(fs.readFileSync(pj, "utf8")); } catch { /* not a Node app */ }
    if (j && j.scripts && j.scripts.test) {
      const deps = Object.keys(j.dependencies || {}).length;
      const skip = deps && !fs.existsSync(path.join(root, d.name, "node_modules")) ? "no node_modules" : "";
      list.push({ app: d.name, cwd: path.join(root, d.name), cmd: "npm test", skip });
      continue;
    }
    // CR-13: the Python apps (Picks, Picks-Core, Picks-Sports, the sports, Ledger), with the same command the deploy plan uses. Their
    // venvs are git-ignored: without one (a fresh clone) the suite is listed as skipped, never run with the system Python.
    const t = testCommand(d.name, exists, read);
    if (t && t.stack === "python") {
      const skip = /^python\b/.test(t.cmd) ? "no venv" : "";
      list.push({ app: d.name, cwd: path.join(root, d.name), cmd: `${t.cmd} -p no:cacheprovider`, skip, python: true, env: PY_ENV[d.name] || {} });
    }
  }
  for (const e of EXTRA) {
    const dir = path.join(root, e, "test");
    if (fs.existsSync(dir) && fs.readdirSync(dir).some((f) => f.endsWith(".test.js")))
      list.push({ app: e.replace(/\//g, "\\"), cwd: path.join(root, e), cmd: `"${process.execPath}" --test "test/*.test.js"`, skip: "" });
  }
  return list;
}

// "# pass 12" / "# fail 0" lines from node --test (the last ones win: they are the totals). Otherwise pytest's summary line:
// "224 passed, 3 skipped in 4.1s" / "1 failed, 223 passed, 2 errors in 5s" (errors count as failures).
function counts(text) {
  const num = (k) => { const m = [...text.matchAll(new RegExp(`^# ${k} (\\d+)`, "gm"))].pop(); return m ? Number(m[1]) : null; };
  const tap = { pass: num("pass"), fail: num("fail") };
  if (tap.pass !== null || tap.fail !== null) return tap;
  const line = [...text.matchAll(/^=*\s*(?:\d+ (?:passed|failed|errors?|skipped|xfailed|xpassed|deselected|warnings?)[, ]*)+ in [\d.]+s.*$/gm)].pop();
  if (!line) return tap;
  const n = (k) => { const m = new RegExp(`(\\d+) ${k}`).exec(line[0]); return m ? Number(m[1]) : 0; };
  return { pass: n("passed"), fail: n("failed") + n("errors?"), skipped: n("skipped") };
}

function killTree(child) {
  if (process.platform === "win32") spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], { stdio: "ignore" });
  else child.kill("SIGKILL");
}

function runOne(s) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let text = "", timedOut = false;
    let tmp = null;
    const extra = {};
    for (const [k, v] of Object.entries(s.env || {})) {
      if (typeof v === "string" && v.startsWith("@tmp")) { tmp = tmp || fs.mkdtempSync(path.join(require("os").tmpdir(), "units-py-")); extra[k] = path.join(tmp, v.slice(5)); }
      else extra[k] = v;
    }
    const pyEnv = s.python ? { PYTHONDONTWRITEBYTECODE: "1", PYTHONIOENCODING: "utf-8" } : {};
    const child = spawn(s.cmd, { cwd: s.cwd, shell: true, windowsHide: true, env: { ...process.env, HUB_PUSH: "off", NODE_ENV: "test", FORCE_COLOR: "0", ...pyEnv, ...extra } });
    child.stdout.on("data", (b) => { text += b; if (text.length > 4e6) text = text.slice(-2e6); });
    child.stderr.on("data", (b) => { text += b; if (text.length > 4e6) text = text.slice(-2e6); });
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, LIMIT_MS);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (tmp) { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ } }
      const c = counts(text);
      const ok = !timedOut && code === 0 && (c.fail === null || c.fail === 0);
      const lastFail = ok ? "" : ((text.match(/^(?:not ok |FAILED |ERROR ).*$/gm) || []).slice(-3).join(" | ") || (timedOut ? `timed out after ${LIMIT_MS / 1000} s` : `exit ${code}`)).slice(0, 300);
      resolve({ app: s.app, ...(s.python ? { python: true } : {}), ok, pass: c.pass ?? 0, fail: c.fail ?? (ok ? 0 : 1), ...(c.skipped ? { skipped: c.skipped } : {}), seconds: Math.round((Date.now() - t0) / 100) / 10, ...(timedOut ? { timed_out: true } : {}), ...(lastFail ? { detail: lastFail } : {}) });
    });
  });
}

async function main(argv) {
  const only = (() => { const i = argv.indexOf("--only"); return i >= 0 ? new Set(String(argv[i + 1] || "").split(",").map((x) => x.trim().toLowerCase())) : null; })();
  const all = suites().filter((s) => !only || only.has(s.app.toLowerCase()));
  const t0 = Date.now(), apps = [], skipped = [];
  for (const s of all) {
    if (s.skip) { skipped.push({ app: s.app, reason: s.skip }); console.log(`SKIP ${s.app} (${s.skip})`); continue; }
    const r = await runOne(s);
    apps.push(r);
    console.log(`${r.ok ? "ok  " : "FAIL"} ${r.app}: ${r.pass} passed, ${r.fail} failed, ${r.seconds} s${r.detail ? ` - ${r.detail}` : ""}`);
  }
  let out;
  if (argv.includes("--merge")) {
    // --merge (nightly fixer, 2026-11-20): re-run only some suites and update just their lines in the existing file, keeping the
    // nightly run's time and the other suites. A suite fixed during the day then shows green the next morning, not a day later.
    let prev = null; try { prev = JSON.parse(fs.readFileSync(OUT, "utf8")); } catch { /* no earlier file: write a fresh one */ }
    const merged = prev ? (prev.apps || []).map((a) => apps.find((r) => r.app === a.app) || a) : apps;
    for (const r of apps) if (!merged.some((a) => a.app === r.app)) merged.push(r);
    const mf = merged.filter((a) => !a.ok).map((a) => a.app);
    out = prev ? { ...prev, ok: mf.length === 0, apps: merged, failed: mf, rechecked_at: new Date().toISOString(), rechecked: apps.map((a) => a.app) }
               : { at: new Date().toISOString(), ok: mf.length === 0, seconds: Math.round((Date.now() - t0) / 1000), apps: merged, skipped, failed: mf };
  } else {
    const failed = apps.filter((a) => !a.ok).map((a) => a.app);
    out = { at: new Date().toISOString(), ok: failed.length === 0, seconds: Math.round((Date.now() - t0) / 1000), apps, skipped, failed };
  }
  const failed = apps.filter((a) => !a.ok).map((a) => a.app);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT + ".tmp", JSON.stringify(out, null, 1));
  fs.renameSync(OUT + ".tmp", OUT);
  console.log(failed.length ? `${failed.length} of ${apps.length} suites FAILED: ${failed.join(", ")}` : `all ${apps.length} suites passed`);
  return failed.length ? 1 : 0;
}

if (require.main === module) main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e); process.exit(2); });
module.exports = { suites, counts };
