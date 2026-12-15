/*
 * lib.js - the thinking behind the /deploy skill (.claude/skills/deploy), as plain functions so it can be tested.
 *
 * Given the files a change touched, it works out which apps are affected, what has to run for each (tests, the app's own deploy
 * script, an elevated install), what could go wrong (secrets, a missing registry line, the shared design system moving every app),
 * and writes the checklist for the HQ PC. It only READS: it never deploys anything. The skill does that, step by step.
 *
 * Everything here takes its inputs as arguments (changes, an `exists` / `read` view of the tree), so tests need no git and no disk.
 */
const path = require("path");

// ---------------------------------------------------------------- the app table
// scripts\app-audit.ps1 keeps one line per service ("Keep the $Apps table in step"), so read it instead of keeping a second list:
//   @{ n = 'HotTub'; s = 'HotTub'; f = 'C:\Apps\HotTub'; p = 8814; k = 'hottub'; ... }
function parseAppTable(text) {
  const out = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const g = (k) => { const m = line.match(new RegExp(`\\b${k}\\s*=\\s*(?:'([^']*)'|(\\d+))`)); return m ? (m[1] ?? Number(m[2])) : null; };
    const n = g("n"), s = g("s"), f = g("f"), p = g("p");
    if (!n || !s || !f || !p || !/^\s*@\{/.test(line)) continue;
    out.push({ name: n, service: s, folder: String(f).replace(/^C:\\Apps\\/i, "").replace(/\\/g, "/"), port: p, key: g("k") || "", sport: /sport\s*=\s*\$true/.test(line) });
  }
  return out;
}

// ---------------------------------------------------------------- what kind of change is this path?
const TOP_FILES = new Set([".gitignore", "CLAUDE.md", "ROADMAP.md"]);
function folderOf(file) {
  if (TOP_FILES.has(file)) return null;
  const parts = file.split("/");
  if (parts[0] === ".claude") return ".claude";
  return parts.length > 1 ? parts[0] : null;
}

// changes: [{ status: "A"|"M"|"D"|"R", file }]
function groupChanges(changes) {
  const by = new Map();
  for (const c of changes) {
    const f = folderOf(c.file) || "(top level)";
    if (!by.has(f)) by.set(f, []);
    by.get(f).push(c);
  }
  return by;
}

// ---------------------------------------------------------------- per app
const PICKS_SHARED_VENV = new Set(["NFL-Picks", "CFB-Picks", "Hoops-Picks", "MLB-Picks", "NHL-Picks", "Soccer-Picks", "Picks-Core"]);
const first = (exists, folder, names) => names.find((n) => exists(`${folder}/${n}`)) || null;

function testCommand(folder, exists, read) {
  try {
    const pkg = JSON.parse(read(`${folder}/package.json`) || "null");
    if (pkg && pkg.scripts && pkg.scripts.test) return { cwd: folder, cmd: "npm test", stack: "node" };
  } catch { /* no package.json, or not JSON */ }
  const py = first(exists, folder, ["backend/tests", "tests"]);
  // The apps keep their dependencies in their own .venv (git-ignored, so it exists on the HQ PC and not in a fresh clone): system Python lacks them.
  // The Picks sports (and Picks-Core) share ONE venv, Picks-Sports\.venv, since their own were removed on 2026-11-24 (OPS-9).
  if (py) {
    const shared = PICKS_SHARED_VENV.has(folder) && exists("Picks-Sports/.venv/Scripts/python.exe");
    const cmd = exists(`${folder}/.venv/Scripts/python.exe`) ? ".venv\\Scripts\\python.exe" : shared ? "..\\Picks-Sports\\.venv\\Scripts\\python.exe" : "python";
    return { cwd: folder, cmd: `${cmd} -m pytest ${py} -q`, stack: "python" };
  }
  return null;
}

// The deploy scripts say "run elevated", but since 2026-10-23 Alex can start / stop / restart every NSSM service without elevation, so a
// script that only builds, tests and stops / starts / restarts its service works unelevated from a Remote Control session. Checked
// 2026-10-24: Ledger, Recomp (bodycomp), Grammy, Family and Dinner Duel all do only that (Ledger deployed unelevated that day).
// These do MORE (icacls, firewall, `nssm set`) and must be elevated.
const ALWAYS_ELEVATED = new Set(["Picks-Core"]);
// Apps whose deploy script is really first-time setup: a code change only needs the service restarted.
const RESTART_INSTEAD = { "lawn-app": { service: "TurfLog", why: "its deploy.ps1 is first-time setup (firewall rule, NSSM settings, tunnel restart): a code change only needs the restart" } };

// `because`: the app's own files did not change, but something it loads at start did (family-core): test it and restart it anyway.
function appPlan(folder, files, ctx, because = null) {
  const { exists, read, apps } = ctx;
  const services = apps.filter((a) => a.folder === folder);
  const deploy = first(exists, folder, ["deploy/deploy.ps1", "deploy.ps1"]);
  const install = first(exists, folder, ["deploy/install-service.ps1", "install-service.ps1", "deploy/install.ps1"]);
  const added = files.some((f) => f.status === "A");
  const onlyDocs = !because && files.every((f) => /\.md$/i.test(f.file) && !/\/(src|public|backend|frontend)\//.test(f.file));
  const scaffold = exists(`${folder}/.scaffold.json`) ? (() => { try { return JSON.parse(read(`${folder}/.scaffold.json`)); } catch { return null; } })() : null;
  // A NEW app is one whose scaffold marker arrives in this change. (Not "missing from app-audit.ps1": register.js adds that row when the app is
  // generated, so once the registry is merged a never-installed app looks exactly like an installed one.)
  const newApp = !!scaffold && files.some((f) => f.status === "A" && f.file === `${folder}/.scaffold.json`);
  const steps = [];
  const notes = [];
  const test = testCommand(folder, exists, read);

  if (onlyDocs) notes.push("Notes only: nothing to deploy.");
  else {
    if (test) steps.push({ kind: "test", ...test });
    if (newApp) {
      steps.push({ kind: "install", script: install, elevated: true, why: "first install: creates the service under its own account, then restart the hub for the tile" });
      steps.push({ kind: "hub-restart", why: "new tile, top-bar button and Today feed" });
    } else if (RESTART_INSTEAD[folder]) {
      const r = RESTART_INSTEAD[folder];
      steps.push({ kind: "deploy", command: `nssm restart ${r.service}`, elevated: false, why: r.why });
    } else if (deploy) {
      steps.push({ kind: "deploy", script: deploy, elevated: ALWAYS_ELEVATED.has(folder), why: ALWAYS_ELEVATED.has(folder) ? "must be elevated" : "tests + service restart + health check; works unelevated" });
    }
    if (folder === "Picks-Core") {
      notes.push("Picks-Core is a library: changing it moves NFL, CFB, Hoops, MLB, NHL and Soccer at once. Run Picks-Core\\tools\\golden\\compare.py (and dom.py if the page changed) and every sport's tests BEFORE Picks-Core\\deploy\\install.ps1 (elevated).");
    }
    if (folder === "Ledger") {
      notes.push("Ledger: never call db.init_db() by hand; deploy.ps1 rebuilds the UI and restarts (unelevated is fine since 2026-10-23), and startup migrates. If the restart fails, new UI is left calling routes the running process lacks: check /api/health after.");
    }
    if (folder === "Hub") steps.push({ kind: "hub-restart", why: "the hub itself changed (apps.js, server, Today page)" });
  }
  if (added && !onlyDocs && !newApp && !services.length && !install && !deploy && !test) notes.push("New or unrecognised folder with nothing to deploy.");
  const sharedDb = files.some((f) => /migrations\/|schema|db\.py|db\.js/i.test(f.file));
  if (sharedDb && !onlyDocs) notes.push("Touches the database layer: migrations run at startup and do not roll back. The nightly snapshot in data\\backups is the way back.");
  return { folder, name: services[0]?.name || scaffold?.name || folder, services: services.map((s) => s.service), port: services[0]?.port || scaffold?.port || null,
    key: services[0]?.key || scaffold?.key || "", newApp, scaffold, files: files.map((f) => f.file), steps, notes, ...(because ? { because } : {}) };
}

// ---------------------------------------------------------------- family-core: the shared server package (AUD-9)
// Every app named in family-core\adopted.txt (first word of each line) requires it at start, so a change to it must test and restart them all.
const isFamilyCoreCode = (file) => file.startsWith("family-core/") && !file.startsWith("family-core/test/") && !/\.md$/i.test(file) && file !== "family-core/adopted.txt";
function familyCoreAdopters(read) {
  return String(read("family-core/adopted.txt") || "").split(/\r?\n/).map((l) => l.trim().split(/\s+/)[0]).filter((w) => w && !w.startsWith("#"));
}

// ---------------------------------------------------------------- specials: shared, scripts, state, the skill itself
function specialNotes(folder, files) {
  const names = files.map((f) => f.file);
  const notes = [], steps = [];
  if (folder === "shared") {
    notes.push("shared/ is the design system: EVERY app serves it from disk, so this changes all of them at once. No restart is needed (static files, `private, no-cache`), but look at the apps after, and run scripts\\app-audit.ps1 (all apps).");
    steps.push({ kind: "audit-all", why: "the shared design system changed" });
  }
  if (folder === "scripts") {
    for (const n of names) {
      if (/scripts\/setup-.*task\.ps1$/.test(n)) notes.push(`${n.split("/").pop()} registers a scheduled task: run it ELEVATED once (idempotent).`);
      if (/scripts\/health-collect\.ps1$/.test(n)) notes.push("health-collect.ps1 takes effect on the next 5-minute HealthCheck run. A new check that fails would push after 15 min: read the diff for rows that report 'bad' before anything exists to satisfy them.");
      if (/scripts\/(app-audit|secrets-probe)\.ps1$/.test(n)) notes.push(`${n.split("/").pop()} runs daily as a Tech row; run it once by hand after the change.`);
      if (/scripts\/new-app\//.test(n)) steps.push({ kind: "test", cwd: "scripts/new-app", cmd: "node --test test/*.test.js", stack: "node" });
      if (/scripts\/deploy\//.test(n)) steps.push({ kind: "test", cwd: "scripts/deploy", cmd: "node --test test/*.test.js", stack: "node" });
      if (/scripts\/ha-.*\.(yaml|py)$/.test(n)) notes.push(`${n.split("/").pop()} is Home Assistant config: follow the "Home Assistant automations" deploy steps in CLAUDE.md (scp, ha core check, then restart).`);
    }
  }
  if (folder === "state") notes.push("state/ is written by export-state.ps1 (04:40 task or an ELEVATED run). Do not hand-edit it, and do not commit an unelevated export (it is lossy).");
  if (folder === ".claude") notes.push("Skill / project settings only: nothing to deploy.");
  if (folder === "access") {
    const base = names.map((n) => n.replace(/^access\//, ""));
    const node = base.filter((n) => ["people.js", "hubpush.js", "home.js", "viewer.js"].includes(n));
    const py = base.filter((n) => ["people.py", "hubpush.py", "viewer.py"].includes(n));
    if (node.length || py.length || base.some((n) => n.startsWith("test/"))) steps.push({ kind: "test", cwd: ".", cmd: "node --test access/test/*.test.js", stack: "node", why: "the shared access code changed" });
    if (node.length) notes.push(`access\\ (${node.join(", ")}) is loaded at start: every Node service that loads access\\ needs a restart (the hub, the Assistant, Grades, Grammy, Smart Home, Binder, Family Tree, House, Deals, Trips and the rest). people.json alone needs none.`);
    if (py.length) notes.push(`access\\ (${py.join(", ")}) is loaded at start: Ledger, Picks and the Picks sports need a restart.`);
    if (!node.length && !py.length && base.some((n) => n === "people.json" || n === "home.json")) notes.push("access\\people.json / home.json are re-read while the apps run: no restart needed.");
    if (base.includes("accessjwt.json")) notes.push("access\\accessjwt.json sets the Cloudflare login-token check (mode off | report | enforce): move to enforce only after a quiet week in report.");
  }
  if (folder === "cloudflared") notes.push("Tunnel config: back up config.yml first, validate with `cloudflared tunnel ingress validate`, then restart FamilyTunnel elevated.");
  return { notes, steps };
}

// ---------------------------------------------------------------- safety checks (blocking)
const FORBIDDEN = [
  [/(^|\/)\.env(\.|$)(?!example)/, "an .env file"], [/(^|\/)data\//, "a data/ folder"], [/\.(db|sqlite3?)(-wal|-shm)?$/, "a database"],
  [/^scripts\/keys\//, "scripts/keys/ (secrets)"], [/^restic\//, "restic/ (repo password)"], [/service-account[^/]*\.json$/i, "a Google service-account key"],
  [/\.(pem|key|pfx|p12)$/i, "a key or certificate"], [/^scripts\/[^/]*\.xml$/, "a Plex startup-backup XML (holds a token)"],
];
function forbiddenFiles(changes) {
  return changes.filter((c) => c.status !== "D").flatMap((c) => { const hit = FORBIDDEN.find(([re]) => re.test(c.file)); return hit ? [{ file: c.file, what: hit[1] }] : []; });
}

const SECRET_LINE = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "a private key"], [/\bAKIA[0-9A-Z]{16}\b/, "an AWS access key"], [/\bghp_[A-Za-z0-9]{30,}\b/, "a GitHub token"],
  [/\bgithub_pat_[A-Za-z0-9_]{30,}\b/, "a GitHub token"], [/\bxox[baprs]-[A-Za-z0-9-]{10,}/, "a Slack token"], [/\bsk-[A-Za-z0-9_-]{24,}/, "an API secret key"],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, "a Google API key"], [/\b(password|passwd|secret|api[_-]?key|token)\b\s*[:=]\s*["'][^"'\s]{10,}["']/i, "a hard-coded secret"],
];
// addedLines: [{ file, line, text }] (only lines the change ADDS). A line carrying `deploy-scan: ok` is a deliberate exception.
function secretHits(addedLines) {
  const hits = [];
  for (const l of addedLines) {
    // The planner's own tests are full of fake keys and tokens on purpose; scanning them would block every deploy of the planner.
    if (l.file.startsWith("scripts/deploy/test/")) continue;
    if (/deploy-scan:\s*ok/.test(l.text) || /(^|\/)test\//.test(l.file) && /example|dummy|fake|test/i.test(l.text)) continue;
    for (const [re, what] of SECRET_LINE) if (re.test(l.text)) { hits.push({ file: l.file, line: l.line, what }); break; }
  }
  return hits;
}

// A new app folder must be in the root allowlist and the registries, or it is invisible to git / the hub / the audit.
function registryGaps(scaffold, texts) {
  if (!scaffold) return [];
  const gaps = [];
  const has = (file, needle) => (texts[file] || "").includes(needle);
  if (!has(".gitignore", `!/${scaffold.service}/`)) gaps.push(".gitignore allowlist (!/" + scaffold.service + "/)");
  if (!has("Hub/src/apps.js", `key: "${scaffold.key}"`)) gaps.push("Hub/src/apps.js (hub tile + Today)");
  if (!has("shared/nav.js", `"/${scaffold.key}/"`)) gaps.push("shared/nav.js (top-bar button)");
  if (!has("scripts/app-audit.ps1", `k = '${scaffold.key}'`)) gaps.push("scripts/app-audit.ps1 (conformance table)");
  if (!has("scripts/health-collect.ps1", `127.0.0.1:${scaffold.port}/healthz`)) gaps.push("scripts/health-collect.ps1 (Tech row)");
  if (!has("scripts/secrets-probe.ps1", `127.0.0.1:${scaffold.port}`)) gaps.push("scripts/secrets-probe.ps1 (leak probe)");
  return gaps;
}

// ---------------------------------------------------------------- the plan
function buildPlan({ changes, addedLines = [], exists, read, env = "cloud" }) {
  const appTable = parseAppTable(read("scripts/app-audit.ps1"));
  const ctx = { exists, read, apps: appTable };
  const groups = groupChanges(changes);
  const apps = [];
  const extra = { notes: [], steps: [] };
  for (const [folder, files] of groups) {
    if (folder === "(top level)") continue;
    const sp = specialNotes(folder, files);
    extra.notes.push(...sp.notes);
    extra.steps.push(...sp.steps);
    const isApp = appTable.some((a) => a.folder === folder) || exists(`${folder}/.scaffold.json`) || exists(`${folder}/package.json`) || exists(`${folder}/deploy/deploy.ps1`) || exists(`${folder}/deploy.ps1`) || exists(`${folder}/deploy/install.ps1`);
    if (isApp && !["scripts", "shared", "state", ".claude", "cloudflared", "access"].includes(folder)) apps.push(appPlan(folder, files, ctx));
  }
  // family-core moved: every adopter is affected even though its own folder did not change.
  let adopters = [];
  if (changes.some((c) => isFamilyCoreCode(c.file))) {
    adopters = familyCoreAdopters(read);
    const why = "loads family-core at start";
    for (const folder of adopters) {
      const have = apps.findIndex((a) => a.folder === folder);
      if (have >= 0) { if (!apps[have].steps.some((s) => s.kind === "deploy" || s.kind === "install")) apps[have] = appPlan(folder, groups.get(folder) || [], ctx, why); }
      else if (exists(`${folder}/package.json`) || appTable.some((a) => a.folder === folder)) apps.push(appPlan(folder, [], ctx, why));
    }
    extra.notes.push(`family-core is loaded at start: every adopter must be tested and restarted to pick this up (${adopters.length}: ${adopters.join(", ")}). Run family-core's own tests first.`);
  }
  // Libraries first, the hub LAST: its deploy script checks every /<key>/ and its tiles read every app, so a new app must exist before it runs.
  const rank = (a) => (a.folder === "Picks-Core" || a.folder === "family-core" ? 0 : a.folder === "Hub" ? 2 : 1);
  apps.sort((x, y) => rank(x) - rank(y) || x.name.localeCompare(y.name));
  const texts = {};
  for (const f of [".gitignore", "Hub/src/apps.js", "shared/nav.js", "scripts/app-audit.ps1", "scripts/health-collect.ps1", "scripts/secrets-probe.ps1"]) texts[f] = read(f) || "";
  const problems = [];
  for (const f of forbiddenFiles(changes)) problems.push({ kind: "forbidden-file", detail: `${f.file} is ${f.what}: it must never be committed` });
  for (const h of secretHits(addedLines)) problems.push({ kind: "secret", detail: `${h.file}:${h.line} looks like ${h.what}` });
  for (const a of apps) for (const g of registryGaps(a.scaffold, texts)) problems.push({ kind: "registry", detail: `${a.name} is missing from ${g}` });
  const hubRestart = apps.some((a) => a.steps.some((s) => s.kind === "hub-restart")) || changes.some((c) => c.file === "Hub/src/apps.js" || c.file === "shared/nav.js" && false);
  const machine = changes.some((c) => /^(scripts\/(setup-|export-state|grant-)|rebuild\/|cloudflared\/)/.test(c.file));
  // App-level warnings (Ledger's init_db trap, Picks-Core moving six sports) belong in the printed notes too, tagged with the app.
  const appNotes = apps.flatMap((a) => a.notes.filter((n) => !/^Notes only/.test(n)).map((n) => `[${a.name}] ${n}`));
  return { env, apps, notes: [...new Set([...extra.notes, ...appNotes])], extraSteps: [...new Map(extra.steps.map((x) => [JSON.stringify(x), x])).values()], problems, hubRestart, machineChange: machine, adopters, auditAll: extra.steps.some((s) => s.kind === "audit-all"),
    nothingToDeploy: !apps.some((a) => a.steps.length) && !extra.steps.length && !extra.notes.some((n) => !/nothing to deploy/i.test(n)) };
}

// ---------------------------------------------------------------- the HQ PC hand-off, as a checklist
function checklist(plan) {
  const out = [];
  const L = (s) => out.push(s);
  if (plan.problems.length) { L("## Fix first (blocking)"); plan.problems.forEach((p) => L(`- ${p.detail}`)); L(""); }
  L("## On the HQ PC (`C:\\Apps`)");
  L("1. `git pull --ff-only` on `main` (the working tree must be clean).");
  let n = 2;
  for (const a of plan.apps) {
    for (const s of a.steps) {
      if (s.kind === "test") L(`${n++}. **${a.name}** tests: \`cd ${s.cwd}; ${s.cmd}\``);
      if (s.kind === "install") L(`${n++}. **${a.name}** first install, **elevated**: \`C:\\Apps\\${a.folder}\\${(s.script || "deploy\\install-service.ps1").replace(/\//g, "\\")}\` (${s.why})`);
      if (s.kind === "deploy") L(`${n++}. **${a.name}**: \`${s.command || `C:\\Apps\\${a.folder}\\${s.script.replace(/\//g, "\\")}`}\` (${s.elevated ? "**elevated**" : "unelevated is fine"}; ${s.why})`);
    }
  }
  if (plan.hubRestart) L(`${n++}. Restart the hub: \`nssm restart FamilyHub\` (its own deploy script runs the hub tests and checks every /<key>/).`);
  for (const s of plan.extraSteps) if (s.kind === "test") L(`${n++}. Tests: \`${s.cwd === "." ? "" : `cd ${s.cwd}; `}${s.cmd}\``);
  for (const a of plan.apps) {
    if (a.steps.some((s) => s.kind === "install" || s.kind === "deploy")) L(`${n++}. Verify **${a.name}**: \`scripts\\app-audit.ps1 -App "${a.name}"\`${a.port ? ` and \`curl.exe -s http://127.0.0.1:${a.port}/healthz\`` : ""}`);
  }
  if (plan.auditAll) L(`${n++}. \`scripts\\app-audit.ps1\` (all apps) and look at two or three apps in a browser.`);
  if (plan.machineChange) L(`${n++}. Machine-level change: run \`scripts\\export-state.ps1\` **elevated** and commit \`state\\\` (the Tech row "Config drift" goes yellow until you do).`);
  L(`${n++}. Record it: \`git update-ref refs/deployed/main HEAD\` (the next /deploy compares against this).`);
  if (plan.adopters && plan.adopters.length) { L(""); L("## Apps that load family-core (each one is tested and restarted above)"); plan.adopters.forEach((x) => L(`- ${x}`)); }
  if (plan.notes.length) { L(""); L("## Read before you run"); plan.notes.forEach((x) => L(`- ${x}`)); }
  return out.join("\n");
}

module.exports = { familyCoreAdopters, isFamilyCoreCode, parseAppTable, folderOf, groupChanges, testCommand, appPlan, specialNotes, forbiddenFiles, secretHits, registryGaps, buildPlan, checklist, ALWAYS_ELEVATED };
