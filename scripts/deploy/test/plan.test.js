const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const lib = require("../lib");
const { run, summary } = require("../plan");

const REAL = path.join(__dirname, "..", "..", "..");
const ROW = (n, s, f, p, k) => `    @{ n = '${n}'; s = '${s}'; f = 'C:\\Apps\\${f}'; p = ${p}; k = '${k}'; t = '/api/today' },`;
const TABLE = ["$Apps = @(", ROW("Hub", "FamilyHub", "Hub", 7800, ""), ROW("HotTub", "HotTub", "HotTub", 8814, "hottub"), ROW("Ledger", "Ledger", "Ledger", 8792, "ledger"),
  "    @{ n = 'NBA';        s = 'NBAPicks';        f = 'C:\\Apps\\Hoops-Picks';     p = 8798; k = ''; t = ''; sport = $true },", ")"].join("\n");

// a tiny fake tree
function tree(files) {
  return { exists: (p) => p in files, read: (p) => (p in files ? files[p] : p === "scripts/app-audit.ps1" ? TABLE : null) };
}
const NODE = JSON.stringify({ scripts: { test: "node --test" } });

test("the app table is read from app-audit.ps1, including shared folders and sport apps", { skip: "checks the full family monorepo, not this kit" }, () => {
  const t = lib.parseAppTable(TABLE);
  assert.deepStrictEqual(t.map((a) => [a.name, a.service, a.folder, a.port, a.key]), [["Hub", "FamilyHub", "Hub", 7800, ""], ["HotTub", "HotTub", "HotTub", 8814, "hottub"], ["Ledger", "Ledger", "Ledger", 8792, "ledger"], ["NBA", "NBAPicks", "Hoops-Picks", 8798, ""]]);
  assert.strictEqual(t[3].sport, true);
  const real = lib.parseAppTable(fs.readFileSync(path.join(REAL, "scripts", "app-audit.ps1"), "utf8"));
  assert.ok(real.length >= 20 && real.every((a) => a.port > 0 && a.service && a.folder));
  assert.ok(real.some((a) => a.name === "Hub" && a.port === 7800) && real.some((a) => a.service === "HotTub"));
});

test("an ordinary app change: its tests, then its own deploy script (unelevated is fine), then verify", () => {
  const t = tree({ "HotTub/package.json": NODE, "HotTub/deploy/deploy.ps1": "x", "HotTub/deploy/install-service.ps1": "x" });
  const p = lib.buildPlan({ ...t, changes: [{ status: "M", file: "HotTub/src/server.js" }, { status: "M", file: "HotTub/public/app.js" }] });
  assert.strictEqual(p.apps.length, 1);
  const a = p.apps[0];
  assert.deepStrictEqual([a.name, a.port, a.newApp], ["HotTub", 8814, false]);
  assert.deepStrictEqual(a.steps.map((s) => s.kind), ["test", "deploy"]);
  assert.strictEqual(a.steps[1].elevated, false);
  assert.strictEqual(a.steps[1].script, "deploy/deploy.ps1");
  assert.strictEqual(p.hubRestart, false);
  const md = lib.checklist(p);
  assert.match(md, /\*\*HotTub\*\* tests: `cd HotTub; npm test`/);
  assert.match(md, /C:\\Apps\\HotTub\\deploy\\deploy\.ps1` \(unelevated is fine/);
  assert.match(md, /app-audit\.ps1 -App "HotTub"/);
  assert.match(md, /127\.0\.0\.1:8814\/healthz/);
  assert.match(md, /git update-ref refs\/deployed\/main HEAD/);
});

test("Ledger deploys unelevated (its script only builds and restarts) and carries its trap", () => {
  const t = tree({ "Ledger/deploy.ps1": "x", "Ledger/install-service.ps1": "x", "Ledger/backend/tests": "d", "Ledger/backend/db.py": "x" });
  const p = lib.buildPlan({ ...t, changes: [{ status: "M", file: "Ledger/backend/db.py" }, { status: "M", file: "Ledger/frontend/src/App.jsx" }] });
  const a = p.apps[0];
  assert.deepStrictEqual(a.steps.map((s) => [s.kind, s.elevated]), [["test", undefined], ["deploy", false]]);
  assert.strictEqual(a.steps[0].cmd, "python -m pytest backend/tests -q");
  assert.ok(a.notes.some((n) => /init_db/.test(n)) && a.notes.some((n) => /migrations run at startup/.test(n)));
  assert.match(lib.checklist(p), /C:\\Apps\\Ledger\\deploy\.ps1` \(unelevated is fine/);
});

test("Turf: its deploy.ps1 is first-time setup, so a code change is just a service restart", () => {
  const t = tree({ "lawn-app/package.json": NODE, "lawn-app/deploy.ps1": "x" });
  const p = lib.buildPlan({ ...t, changes: [{ status: "M", file: "lawn-app/server.js" }] });
  const d = p.apps[0].steps.find((s) => s.kind === "deploy");
  assert.deepStrictEqual([d.command, d.elevated, d.script], ["nssm restart TurfLog", false, undefined]);
  assert.match(lib.checklist(p), /`nssm restart TurfLog` \(unelevated is fine/);
});

test("python apps test with their own venv when it exists (the HQ PC), plain python otherwise (a fresh clone)", () => {
  assert.strictEqual(lib.testCommand("Ledger", (p) => p === "Ledger/backend/tests", () => null).cmd, "python -m pytest backend/tests -q");
  assert.strictEqual(lib.testCommand("Ledger", (p) => ["Ledger/backend/tests", "Ledger/.venv/Scripts/python.exe"].includes(p), () => null).cmd, ".venv\\Scripts\\python.exe -m pytest backend/tests -q");
});

test("a Picks sport tests with the shared Picks-Sports venv (its own is gone since OPS-9), plain python in a fresh clone", () => {
  assert.strictEqual(lib.testCommand("NFL-Picks", (p) => ["NFL-Picks/tests", "Picks-Sports/.venv/Scripts/python.exe"].includes(p), () => null).cmd, "..\\Picks-Sports\\.venv\\Scripts\\python.exe -m pytest tests -q");
  assert.strictEqual(lib.testCommand("NFL-Picks", (p) => p === "NFL-Picks/tests", () => null).cmd, "python -m pytest tests -q");
  assert.strictEqual(lib.testCommand("Ledger", (p) => ["Ledger/backend/tests", "Picks-Sports/.venv/Scripts/python.exe"].includes(p), () => null).cmd, "python -m pytest backend/tests -q");
});

test("a brand-new scaffolded app: install elevated, hub restart, and the registry lines must all be there", () => {
  const scaffold = { name: "Binder", key: "binder", service: "Binder", port: 8818 };
  const files = { "Binder/.scaffold.json": JSON.stringify(scaffold), "Binder/package.json": NODE, "Binder/deploy/deploy.ps1": "x", "Binder/deploy/install-service.ps1": "x" };
  const changes = ["Binder/src/server.js", "Binder/package.json", "Binder/.scaffold.json"].map((file) => ({ status: "A", file }));
  const gappy = lib.buildPlan({ ...tree({ ...files, ".gitignore": "!/Aquarium/" }), changes });
  assert.strictEqual(gappy.apps[0].newApp, true);
  assert.deepStrictEqual(gappy.apps[0].steps.map((s) => s.kind), ["test", "install", "hub-restart"]);
  assert.strictEqual(gappy.hubRestart, true);
  const gaps = gappy.problems.filter((x) => x.kind === "registry").map((x) => x.detail);
  assert.strictEqual(gaps.length, 6);
  assert.ok(gaps.some((g) => /\.gitignore/.test(g)) && gaps.some((g) => /apps\.js/.test(g)) && gaps.some((g) => /nav\.js/.test(g)));
  const full = lib.buildPlan({ ...tree({ ...files, ".gitignore": "!/Binder/\n", "Hub/src/apps.js": 'key: "binder"', "shared/nav.js": '["/binder/", "Binder"', "scripts/app-audit.ps1": TABLE + "\nk = 'binder'",
    "scripts/health-collect.ps1": "http://127.0.0.1:8818/healthz", "scripts/secrets-probe.ps1": "= 'http://127.0.0.1:8818'" }), changes });
  assert.deepStrictEqual(full.problems, []);
  assert.match(lib.checklist(full), /first install, \*\*elevated\*\*/);
});

test("a new app is still new when its app-audit row is already merged; once installed, an ordinary change is an ordinary deploy", () => {
  const scaffold = { name: "Binder", key: "binder", service: "Binder", port: 8818 };
  const table = TABLE + "\n" + ROW("Binder", "Binder", "Binder", 8818, "binder");
  const files = { "scripts/app-audit.ps1": table, "Binder/.scaffold.json": JSON.stringify(scaffold), "Binder/package.json": NODE, "Binder/deploy/deploy.ps1": "x", "Binder/deploy/install-service.ps1": "x" };
  const fresh = lib.buildPlan({ ...tree(files), changes: ["Binder/.scaffold.json", "Binder/src/server.js"].map((file) => ({ status: "A", file })) });
  assert.strictEqual(fresh.apps[0].newApp, true);
  assert.deepStrictEqual(fresh.apps[0].steps.map((s) => s.kind), ["test", "install", "hub-restart"]);
  assert.match(lib.checklist(fresh), /first install, \*\*elevated\*\*/);
  const later = lib.buildPlan({ ...tree(files), changes: [{ status: "M", file: "Binder/src/server.js" }] });
  assert.strictEqual(later.apps[0].newApp, false);
  assert.deepStrictEqual(later.apps[0].steps.map((s) => s.kind), ["test", "deploy"]);
});

test("the hub, shared design system, Picks-Core, scripts and state each carry their own warning", () => {
  const t = tree({ "Hub/package.json": NODE, "Hub/deploy/deploy.ps1": "x", "Picks-Core/deploy/install.ps1": "x" });
  const p = lib.buildPlan({ ...t, changes: [
    { status: "M", file: "Hub/src/apps.js" }, { status: "M", file: "shared/family.css" }, { status: "M", file: "Picks-Core/picks_core/slate.py" },
    { status: "A", file: "scripts/setup-binder-task.ps1" }, { status: "M", file: "scripts/health-collect.ps1" }, { status: "M", file: "scripts/new-app/register.js" }, { status: "M", file: "state/services.json" },
  ] });
  assert.strictEqual(p.hubRestart, true);
  assert.strictEqual(p.auditAll, true);
  assert.strictEqual(p.machineChange, true);
  const n = p.notes.join("\n");
  assert.match(n, /EVERY app serves it from disk/);
  assert.match(n, /Picks-Core is a library/);
  assert.match(n, /registers a scheduled task: run it ELEVATED/);
  assert.match(n, /next 5-minute HealthCheck run/);
  assert.match(n, /do not commit an unelevated export/);
  assert.ok(p.extraSteps.some((s) => s.cwd === "scripts/new-app"));
  const md = lib.checklist(p);
  assert.match(md, /export-state\.ps1` \*\*elevated\*\*/);
  assert.match(md, /Restart the hub: `nssm restart FamilyHub`/);
});

test("order: libraries first, the hub last (its deploy checks every /<key>/, so new apps must exist before it runs)", () => {
  const t = tree({ "Hub/package.json": NODE, "Hub/deploy/deploy.ps1": "x", "HotTub/package.json": NODE, "HotTub/deploy/deploy.ps1": "x", "Picks-Core/deploy/install.ps1": "x",
    "Binder/.scaffold.json": JSON.stringify({ name: "Binder", key: "binder", service: "Binder", port: 8818 }), "Binder/package.json": NODE, "Binder/deploy/install-service.ps1": "x" });
  const p = lib.buildPlan({ ...t, changes: [{ status: "M", file: "Hub/src/server.js" }, { status: "M", file: "HotTub/src/server.js" }, { status: "A", file: "Binder/.scaffold.json" }, { status: "M", file: "Picks-Core/x.py" }] });
  assert.deepStrictEqual(p.apps.map((a) => a.name), ["Picks-Core", "Binder", "HotTub", "Hub"]);
  const md = lib.checklist(p);
  assert.ok(md.indexOf("**Binder** first install") < md.indexOf("**Hub**:"), "Binder is installed before the hub deploys");
});

test("the planner's own test fixtures are never flagged as secrets (but the same line anywhere else is)", () => {
  const line = (file) => [{ file, line: 1, text: "-----BEGIN PRIVATE KEY-----" }];
  assert.deepStrictEqual(lib.secretHits(line("scripts/deploy/test/plan.test.js")), []);
  assert.strictEqual(lib.secretHits(line("Trips/src/x.js")).length, 1);
  assert.strictEqual(lib.secretHits(line("scripts/deploy/lib.js")).length, 1, "only the fixtures folder is exempt");
});

test("notes and skills only: nothing to deploy", () => {
  const p = lib.buildPlan({ ...tree({}), changes: [{ status: "M", file: "ROADMAP.md" }, { status: "M", file: "CLAUDE.md" }, { status: "A", file: ".claude/skills/deploy/SKILL.md" }] });
  assert.strictEqual(p.apps.length, 0);
  assert.strictEqual(p.nothingToDeploy, true);
  assert.match(summary({ env: "cloud", base: "main", ...p }), /Nothing here needs deploying/);
  const docs = lib.buildPlan({ ...tree({ "HotTub/package.json": NODE, "HotTub/deploy/deploy.ps1": "x" }), changes: [{ status: "M", file: "HotTub/CLAUDE.md" }] });
  assert.deepStrictEqual(docs.apps[0].steps, []);
  assert.match(docs.apps[0].notes[0], /Notes only/);
});

test("secrets and files that must never be committed block the deploy", () => {
  const added = (text, file = "Trips/src/x.js") => [{ file, line: 1, text }];
  for (const [text, what] of [
    ["-----BEGIN PRIVATE KEY-----", /private key/], ["const k = 'AKIAABCDEFGHIJKLMNOP'", /AWS/], ["ghp_" + "a".repeat(36), /GitHub/],
    ["token: 'xoxb-1234567890-abcdef'", /Slack|secret/], ["const key = 'AIza" + "B".repeat(35) + "'", /Google/], ['password = "hunter2hunter2"', /hard-coded/], ["sk-" + "x".repeat(30), /secret key/],
  ]) assert.match(lib.secretHits(added(text))[0].what, what, text);
  assert.deepStrictEqual(lib.secretHits(added("const note = 'the password is kept in 1Password'")), []);
  assert.deepStrictEqual(lib.secretHits(added('password = "hunter2hunter2" // deploy-scan: ok')), []);
  assert.deepStrictEqual(lib.secretHits(added('password = "dummy-password-value"', "Trips/test/api.test.js")), [], "obvious test fixtures are let through");
  const bad = lib.forbiddenFiles([".env", "Ledger/.env.production", "Ledger/data/ledger.db", "Hub/data/health.json", "scripts/keys/a.txt", "restic/repo-password.txt", "Trips/service-account.json", "x/tls.pem", "scripts/plex-backup.xml", "Ledger/.env.example", "Hub/src/server.js"].map((file) => ({ status: "A", file })));
  assert.deepStrictEqual(bad.map((b) => b.file), [".env", "Ledger/.env.production", "Ledger/data/ledger.db", "Hub/data/health.json", "scripts/keys/a.txt", "restic/repo-password.txt", "Trips/service-account.json", "x/tls.pem", "scripts/plex-backup.xml"]);
  assert.deepStrictEqual(lib.forbiddenFiles([{ status: "D", file: ".env" }]), [], "deleting one is fine");
  const p = lib.buildPlan({ ...tree({}), changes: [{ status: "A", file: "Hub/data/x.json" }], addedLines: added('const t = "ghp_' + "z".repeat(36) + '"') });
  assert.deepStrictEqual(p.problems.map((x) => x.kind).sort(), ["forbidden-file", "secret"]);
  assert.match(lib.checklist(p), /Fix first \(blocking\)/);
});

// ---- the git side, against a throwaway repository
function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deployplan-"));
  const g = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, encoding: "utf8" });
  const put = (f, text) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); };
  g("init", "-q", "-b", "main");
  put("scripts/app-audit.ps1", TABLE);
  put("HotTub/package.json", NODE);
  put("HotTub/deploy/deploy.ps1", "x");
  put("HotTub/src/server.js", "a\nb\n");
  put("ROADMAP.md", "r\n");
  g("add", "-A"); g("commit", "-q", "-m", "base");
  return { dir, g, put };
}

test("git: committed, uncommitted, new and renamed files are all seen against the base; added lines get real line numbers", () => {
  const r = repo();
  r.g("checkout", "-q", "-b", "feature");
  r.put("HotTub/src/server.js", "a\nb\nconst token = 'ghp_" + "q".repeat(36) + "'\n");   // line 3, committed
  r.g("commit", "-qam", "feature");
  r.put("ROADMAP.md", "r\nmore\n");                                                         // uncommitted edit
  r.put("HotTub/src/new.js", "x\n");                                                        // untracked
  fs.renameSync(path.join(r.dir, "HotTub/deploy/deploy.ps1"), path.join(r.dir, "HotTub/deploy/deploy2.ps1"));
  r.g("add", "-A");
  const { plan } = run(["--base", "main"], r.dir);
  assert.strictEqual(plan.base, "main");
  assert.deepStrictEqual(plan.apps.map((a) => a.name), ["HotTub"]);
  assert.ok(plan.apps[0].files.includes("HotTub/src/new.js") && plan.apps[0].files.includes("HotTub/src/server.js"));
  const secret = plan.problems.find((p) => p.kind === "secret");
  assert.match(secret.detail, /HotTub\/src\/server\.js:3 looks like a GitHub token/);
  assert.strictEqual(plan.env, "cloud");
});

test("git: untracked files are scanned too, and --since-deploy uses refs/deployed/main when it exists", () => {
  const r = repo();
  r.put("HotTub/src/leak.js", "ok\nconst k = 'AIza" + "C".repeat(35) + "'\n");
  assert.match(run(["--base", "main"], r.dir).plan.problems[0].detail, /leak\.js:2 looks like a Google API key/);
  r.g("add", "-A"); r.g("commit", "-qm", "second");
  r.g("update-ref", "refs/deployed/main", "HEAD");
  r.put("HotTub/src/server.js", "a\nb\nc\n"); r.g("commit", "-qam", "third");
  r.g("update-ref", "-d", "refs/deployed/main");
  assert.throws(() => run(["--since-deploy"], r.dir), /no record of what is deployed yet/, "no ref: stop and ask, never compare main with itself");
  r.g("update-ref", "refs/deployed/main", "HEAD~1");
  const since = run(["--since-deploy"], r.dir).plan;
  assert.strictEqual(since.base, "refs/deployed/main");
  assert.deepStrictEqual(since.apps[0].files, ["HotTub/src/server.js"], "only what changed since the last deploy");
  assert.strictEqual(run([], r.dir).plan.base, "main");
  assert.throws(() => run(["--wat"], r.dir), /unknown option/);
});
