/* "Is it me?" step 2 (2026-12-12): change failure rate on fixture git logs, deploy records and problem logs. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubfailrate-"));
process.env.HEALTH_FILE = path.join(tmp, "health.json");
process.env.MEDIA_FILE = path.join(tmp, "media.json");
process.env.CALENDAR_KEY_FILE = path.join(tmp, "no-key.json");
process.env.INBOX_DIR = path.join(tmp, "inbox");
const FR = require("../src/failrate");

const ALEX = { headers: { "Cf-Access-Authenticated-User-Email": "alex@example.com" } };
const KID = { headers: { "Cf-Access-Authenticated-User-Email": "kid@example.com" } };
const H = 3600e3;
const iso = (ms) => new Date(ms).toISOString();
const sha = (n) => String(n).padStart(4, "0").repeat(10);   // 40 chars
// a `git log --first-parent --format=@@%H%x09%cI%x09%s --name-only` block; list is oldest first, output newest first like git
function gitLog(list) {
  return [...list].reverse().map((c) => `@@${sha(c.n)}\t${iso(c.at)}\t${c.title || `change ${c.n}`}\n${(c.files || []).join("\n")}\n`).join("\n");
}
const problem = (row, group, start, colour = "red") => ({ row, group, start: iso(start), end: iso(start + H), colour });

test("changes: only app code counts; docs, notes and root files don't", () => {
  assert.deepStrictEqual(["Picks/src/a.js", "Picks/CLAUDE.md", "Picks/docs/x.txt", "README.md", "scripts\\deploy\\run.js", "docs/ROADMAP.md"].map(FR.isCode),
    [true, false, false, false, true, false]);
  const c = FR.parseChanges(gitLog([
    { n: 1, at: Date.parse("2026-12-01T12:00:00Z"), title: "Merge pull request #5 from your-github-name/duet/x", files: ["Picks/src/a.js", "Picks/CLAUDE.md", "family-core/time.js"] },
    { n: 2, at: Date.parse("2026-12-02T12:00:00Z"), title: "Queue: notes", files: ["docs/OVERNIGHT-QUEUE.md", "Hub/CLAUDE.md"] },
  ]));
  assert.deepStrictEqual(c.map((x) => [x.sha, x.code, x.apps]), [[sha(2), false, []], [sha(1), true, ["Picks", "family-core"]]]);
  assert.deepStrictEqual(["Merge pull request #5 from your-github-name/duet/x", "Merge duet/heat-camp", "Merge overnight/tracks-ski: x", "Trips: fix"].map(FR.kindOf),
    ["Claude Duet", "Claude Duet", "Overnight runner", "By hand"]);
});

test("deploy record: a real repo's refs/deployed/main reflog, created by --create-reflog and appended by a plain update-ref", (t) => {
  const r = path.join(tmp, "repo");
  const g = (...a) => execFileSync("git", ["-C", r, ...a], { encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@x", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@x" } });
  try { fs.mkdirSync(r); g("init", "-q"); } catch { t.skip("no git"); return; }
  g("commit", "-q", "--allow-empty", "-m", "a"); const a = g("rev-parse", "HEAD").trim();
  g("commit", "-q", "--allow-empty", "-m", "b"); const b = g("rev-parse", "HEAD").trim();
  g("update-ref", "--create-reflog", "refs/deployed/main", a);   // what scripts\deploy\run.js now runs
  g("update-ref", "refs/deployed/main", b);                       // an older habit: still recorded once the reflog exists
  const rl = FR.parseReflog(g("log", "-g", "--date=iso-strict", "--format=%H%x09%gd", "refs/deployed/main"));
  assert.deepStrictEqual(rl.map((x) => x.sha), [a, b]);
  assert.ok(rl.every((x) => Number.isFinite(Date.parse(x.at))));
});

test("deploys: each code change goes live when the ref moved past it; older ones and a missing record use merge time", () => {
  const T = Date.parse("2026-12-01T12:00:00Z");
  const changes = FR.parseChanges(gitLog([
    { n: 1, at: T, files: ["Picks/a.js"] },
    { n: 2, at: T + 1 * H, files: ["Picks/a.js"] },
    { n: 3, at: T + 2 * H, files: ["Ride/a.js"] },
    { n: 9, at: T + 2.5 * H, files: ["docs/x.md"] },        // docs only: never a deploy
    { n: 4, at: T + 3 * H, files: ["Ride/a.js"] },
    { n: 5, at: T + 4 * H, files: ["Hub/a.js"] },
  ]));
  const reflog = [
    { sha: sha(2), at: iso(T + 1.5 * H) },
    { sha: sha(4), at: iso(T + 5 * H) },     // 3 and 4 go live together
    { sha: sha(3), at: iso(T + 6 * H) },     // a rollback: nothing new
    { sha: sha(5), at: iso(T + 8 * H) },     // 4 again (already counted) and 5
  ];
  const d = FR.deploys(changes, reflog);
  assert.deepStrictEqual(d.map((x) => [x.sha.slice(0, 4), x.deployed_at, x.estimated]).sort(), [
    ["0001", iso(T), true],
    ["0002", iso(T + 1.5 * H), false],
    ["0003", iso(T + 5 * H), false],
    ["0004", iso(T + 5 * H), false],
    ["0005", iso(T + 8 * H), false],
  ]);
  // no reflog yet: everything up to the current ref, at merge time, marked estimated; nothing newer is live
  assert.deepStrictEqual(FR.deploys(changes, [], sha(3)).map((x) => [x.sha.slice(0, 4), x.estimated]).sort(), [["0001", true], ["0002", true], ["0003", true]]);
  // the record started before the oldest change we read: everything we read went live at the later entries
  assert.deepStrictEqual(FR.deploys(changes, [{ sha: "ffff", at: iso(T - 48 * H) }, { sha: sha(5), at: iso(T + 9 * H) }]).map((x) => x.estimated), [false, false, false, false, false]);
  assert.deepStrictEqual(FR.deploys(changes, []), []);
});

test("rate per month: failed = a problem in a changed app within 24 h; other apps, later problems and the internet don't count", () => {
  const nov = Date.parse("2026-11-03T15:00:00Z");
  const list = [];
  for (let i = 0; i < 12; i++) list.push({ n: 100 + i, at: nov + i * 48 * H, title: i % 2 ? "Merge overnight/x" : "Merge pull request #1 from your-github-name/duet/y", files: [i < 6 ? "Picks/a.js" : "Ride/b.js"] });
  const dec = Date.parse("2026-12-02T15:00:00Z");
  for (let i = 0; i < 9; i++) list.push({ n: 200 + i, at: dec + i * 24 * H, title: "Trips: fix", files: ["Trips/a.js"] });
  const changes = FR.parseChanges(gitLog(list));
  const reflog = list.map((c) => ({ sha: sha(c.n), at: iso(c.at + 0.5 * H) }));   // every change deployed half an hour after merging
  const at = (n) => list.find((c) => c.n === n).at + 0.5 * H;
  const problems = [
    problem("Picks", "Family apps", at(100) + 2 * H),            // failed: same app, 2 h later
    problem("Ride", "Family apps", at(107) + 23 * H, "amber"),    // failed: amber counts too
    problem("Picks", "Family apps", at(102) + 25 * H),           // 25 h after: too late
    problem("Plex", "Media", at(104) + 1 * H),                   // another app
    problem("Internet", "Machine", at(110) + 1 * H),             // outside
    problem("Trips", "Family apps", at(200) - 1 * H),            // before the deploy: not caused by it
  ];
  const s = FR.summarize({ changes, reflog, problems, now: Date.parse("2026-12-20T18:00:00Z") });
  assert.deepStrictEqual(s.months.map((m) => [m.month, m.deploys, m.failed, m.rate, m.band, m.partial]), [
    ["2026-12", 9, 0, null, "not_enough", true],
    ["2026-11", 12, 2, 17, "high", false],
  ]);
  assert.match(s.months[1].words, /^17%: 2 of 12 deploys .*above the 0-15% band/);
  assert.match(s.months[0].words, /not enough yet \(9 deploys, 10 needed\)/);
  assert.deepStrictEqual(s.apps.map((x) => [x.name, x.failed, x.deploys]), [["Picks", 1, 6], ["Ride", 1, 6]]);
  assert.deepStrictEqual(s.kinds.map((x) => [x.name, x.failed, x.deploys]), [["Claude Duet", 1, 6], ["Overnight runner", 1, 6]]);
  assert.deepStrictEqual(s.recent_failed.map((r) => r.problems.map((p) => p.row)), [["Ride"], ["Picks"]]);
  assert.strictEqual(s.estimated, false);
});

test("rate per month: inside the band; family-core changes are behind Family apps problems", () => {
  const T = Date.parse("2026-10-05T15:00:00Z");
  const list = [];
  for (let i = 0; i < 10; i++) list.push({ n: 300 + i, at: T + i * 48 * H, title: "Hub: x", files: [i === 0 ? "family-core/time.js" : "Hub/a.js"] });
  const changes = FR.parseChanges(gitLog(list));
  const reflog = list.map((c) => ({ sha: sha(c.n), at: iso(c.at) }));
  const s = FR.summarize({ changes, reflog, problems: [problem("Chores", "Family apps", T + 3 * H)], now: Date.parse("2026-11-01T18:00:00Z") });
  assert.deepStrictEqual(s.months.map((m) => [m.month, m.deploys, m.failed, m.rate, m.band]), [["2026-10", 10, 1, 10, "good"]]);
  assert.deepStrictEqual(s.apps.map((x) => x.name), ["family-core"]);
  assert.deepStrictEqual(s.kinds.map((x) => [x.name, x.failed]), [["By hand", 1]]);
});

test("/_hub/failure-rate: Alex only; the Timeline page carries the card", async () => {
  process.env.PROBLEM_LOG_FILE = path.join(tmp, "no-log-yet.json");   // before the first health check: an empty log
  const { app } = require("../src/server");
  const now = Date.now();
  const changes = FR.parseChanges(gitLog([{ n: 7, at: now - 5 * H, files: ["Picks/a.js"] }]));
  app.locals.failrateSource = async () => ({ changes, reflog: [], current: sha(7), status: { changes: "1 code change(s) on main", deploys: "no deploy record yet" } });
  const srv = app.listen(0);
  await new Promise((r) => srv.once("listening", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    assert.strictEqual((await fetch(`${base}/_hub/failure-rate`, KID)).status, 403);
    assert.strictEqual((await fetch(`${base}/_hub/failure-rate`)).status, 403);
    const r = await (await fetch(`${base}/_hub/failure-rate`, ALEX)).json();
    assert.deepStrictEqual([r.months.length, r.months[0].deploys, r.months[0].band, r.estimated, r.good_max], [1, 1, "not_enough", true, 15]);
    assert.match(r.sources.deploys, /no deploy record/);
    const page = await (await fetch(`${base}/tech/timeline/`, ALEX)).text();
    assert.match(page, /Change failure rate/);
    assert.match(page, /\/_hub\/failure-rate/);
  } finally { srv.close(); }
});

test("source: git read through a runner, cached an hour; no reflog falls back to the current ref; failures are named", async () => {
  const calls = [];
  const src = FR.makeSource({ runGit: async (args) => {
    calls.push(args[0] + (args[1] === "-g" ? " -g" : ""));
    if (args[1] === "-g") throw new Error("fatal: your current branch has no reflog");
    if (args[0] === "rev-parse") return sha(1) + "\n";
    return `@@${sha(1)}\t2026-12-10T07:30:00-06:00\tPicks: x\nPicks/a.js\n`;
  } });
  const now = Date.parse("2026-12-10T20:00:00Z");
  const a = await src(now);
  assert.deepStrictEqual([a.changes.length, a.reflog.length, a.current], [1, 0, sha(1)]);
  assert.match(a.status.deploys, /deploy times are merge times/);
  await src(now + 30 * 60e3);
  assert.deepStrictEqual(calls, ["log", "log -g", "rev-parse"]);
  const bad = FR.makeSource({ runGit: async () => { throw new Error("fatal: detected dubious ownership in repository at 'C:/Apps'\nmore"); } });
  const b = await bad(now);
  assert.match(b.status.changes, /^could not read git: fatal: detected dubious ownership/);
  assert.strictEqual(b.status.deploys, "no refs/deployed/main");
});
