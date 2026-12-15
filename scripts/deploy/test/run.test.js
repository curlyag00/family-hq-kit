// run.js: the HQ PC deploy orchestration, run against a fake machine.
const test = require("node:test");
const assert = require("node:assert");
const { stepsFor, execute, parseArgs } = require("../run");

const app = (folder, port, steps, name = folder) => ({ folder, name, port, steps });
const T = (cwd) => ({ kind: "test", cwd, cmd: "npm test" });
const D = (extra = {}) => ({ kind: "deploy", script: "deploy/deploy.ps1", elevated: false, ...extra });
const plan = (apps, extra = {}) => ({ apps, problems: [], extraSteps: [], hubRestart: false, ...extra });

function fake({ failOn = [], down = [] } = {}) {
  const calls = [], lines = [];
  const bad = (s) => failOn.some((f) => s.includes(f));
  return { calls, lines, deps: {
    log: (m) => lines.push(m),
    exec(cmd, cwd = ".") { calls.push(`exec ${cmd}${cwd !== "." ? ` @${cwd}` : ""}`); return { ok: !bad(cmd) }; },
    ps1(script) { calls.push(`ps1 ${script}`); return { ok: !bad(script) }; },
    async health(port) { calls.push(`health ${port}`); return !down.includes(port); },
  } };
}

test("stepsFor: the deploy script runs its own tests, so a separate test step is dropped; an app with no script keeps it", () => {
  assert.deepStrictEqual(stepsFor(app("Games", 1, [T("Games"), D()])), [{ type: "script", script: "Games\\deploy\\deploy.ps1" }]);
  assert.deepStrictEqual(stepsFor(app("family-core", null, [T("family-core")])), [{ type: "test", cwd: "family-core", cmd: "npm test" }]);
  assert.deepStrictEqual(stepsFor(app("lawn-app", 3300, [T("lawn-app"), { kind: "deploy", command: "nssm restart TurfLog", elevated: false }])),
    [{ type: "test", cwd: "lawn-app", cmd: "npm test" }, { type: "command", cmd: "nssm restart TurfLog" }]);
});

test("stepsFor: elevated steps and first installs are left for Alex, never run", () => {
  const s = stepsFor(app("X", 1, [T("X"), { kind: "install" }]));
  assert.ok(s.some((x) => x.type === "alex"));
  assert.ok(!s.some((x) => x.type === "script"));
  assert.ok(stepsFor(app("Y", 1, [D({ elevated: true })])).every((x) => x.type === "alex"));
});

test("a clean run: apps in order, health after each, the hub LAST and restarted, then the extras", async () => {
  const f = fake();
  const p = plan([app("Hub", 7800, [T("Hub"), D(), { kind: "hub-restart" }]), app("Games", 8828, [T("Games"), D()]), app("Aquarium", 8807, [T("Aquarium"), D()])],
    { hubRestart: true, extraSteps: [{ kind: "test", cwd: "scripts/new-app", cmd: "node --test" }, { kind: "audit-all" }] });
  const r = await execute(p, {}, f.deps);
  assert.ok(r.ok);
  assert.deepStrictEqual(r.done, ["Games", "Aquarium", "Hub"]);
  assert.deepStrictEqual(f.calls, ["ps1 Games\\deploy\\deploy.ps1", "health 8828", "ps1 Aquarium\\deploy\\deploy.ps1", "health 8807", "ps1 Hub\\deploy\\deploy.ps1",
    "exec nssm restart FamilyHub", "health 7800", "exec node --test @scripts/new-app", "ps1 scripts\\app-audit.ps1"]);
});

test("the first failure stops everything: later apps are not touched", async () => {
  const f = fake({ failOn: ["Binder"] });
  const r = await execute(plan([app("Aquarium", 1, [D()]), app("Binder", 2, [D()]), app("Chores", 3, [D()])]), {}, f.deps);
  assert.strictEqual(r.ok, false);
  assert.match(r.failed, /^Binder: deploy failed/);
  assert.deepStrictEqual(r.done, ["Aquarium"]);
  assert.ok(!f.calls.some((c) => c.includes("Chores")));
});

test("an app that deploys but does not answer /healthz stops the run", async () => {
  const f = fake({ down: [2] });
  const r = await execute(plan([app("A", 1, [D()]), app("B", 2, [D()]), app("C", 3, [D()])]), {}, f.deps);
  assert.strictEqual(r.ok, false);
  assert.match(r.failed, /^B: no answer from/);
  assert.ok(!f.calls.some((c) => c.includes("C\\")));
});

test("blockers in the plan stop before anything runs", async () => {
  const f = fake();
  const r = await execute({ apps: [app("A", 1, [D()])], problems: [{ detail: "a secret" }], extraSteps: [] }, {}, f.deps);
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(f.calls, []);
});

test("--from resumes at an app; --only runs just those; a partial run skips the whole-machine extras", async () => {
  let f = fake();
  const p = plan([app("A", 1, [D()]), app("B", 2, [D()]), app("C", 3, [D()])], { extraSteps: [{ kind: "audit-all" }] });
  let r = await execute(p, { from: "b" }, f.deps);
  assert.deepStrictEqual([r.skipped, r.done], [["A"], ["B", "C"]]);
  assert.ok(!f.calls.some((c) => c.includes("audit")));
  f = fake();
  r = await execute(p, { only: ["c"] }, f.deps);
  assert.deepStrictEqual(r.done, ["C"]);
  r = await execute(p, { from: "nope" }, fake().deps);
  assert.strictEqual(r.ok, false);
});

test("a step for Alex is reported and does not stop the rest", async () => {
  const f = fake();
  const r = await execute(plan([app("New", 1, [{ kind: "install" }]), app("B", 2, [D()])]), {}, f.deps);
  assert.ok(r.ok);
  assert.strictEqual(r.forAlex.length, 1);
  assert.deepStrictEqual(r.done, ["New", "B"]);
});

test("dry run never waits on /healthz", async () => {
  const f = fake({ down: [1] });
  const r = await execute(plan([app("A", 1, [D()])], {}), { dryRun: true }, f.deps);
  assert.ok(r.ok);
  assert.ok(!f.calls.some((c) => c.startsWith("health")));
});

test("parseArgs", () => {
  assert.deepStrictEqual(parseArgs(["--dry-run", "--from", "Games", "--only", "Games, Hub", "--no-pull", "--base", "abc"]),
    { dryRun: true, from: "Games", only: ["games", "hub"], noPull: true, base: "abc" });
  assert.throws(() => parseArgs(["--nope"]));
});
