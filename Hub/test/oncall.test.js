/* On-call engineer, trial (2026-12-12): the trigger (red 15 min), the nightly limit of 3, the report folder as the only place written,
   and the routes (runner token; Alex only). The runner's half (read-only tool list, the snapshot folder) is tested in Assistant. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "huboncall-"));
process.env.HEALTH_FILE = path.join(tmp, "data", "health.json");
process.env.MEDIA_FILE = path.join(tmp, "media.json");
process.env.CALENDAR_KEY_FILE = path.join(tmp, "no-key.json");
process.env.INBOX_DIR = path.join(tmp, "inbox");
process.env.PROBLEM_LOG_FILE = path.join(tmp, "data", "problem-log.json");
const PL = require("../src/problemlog");
const OC = require("../src/oncall");

const ALEX = { "Cf-Access-Authenticated-User-Email": "alex@example.com" };
const KID = { "Cf-Access-Authenticated-User-Email": "kid@example.com" };
const M = 60e3;
const iso = (ms) => new Date(ms).toISOString();
const T0 = Date.parse("2026-12-12T03:00:00Z");   // Friday 21:00 Central
function health(rows = {}) {
  const groups = {};
  for (const [k, status] of Object.entries(rows)) { const [g, n] = k.split(" / "); (groups[g] = groups[g] || []).push({ name: n, status, detail: `${n} is ${status}` }); }
  return { at: "x", groups: Object.entries(groups).map(([name, items]) => ({ name, items })) };
}
// the problem log after a run of health checks: [[minute, rows], ...]
const logOf = (runs) => runs.reduce((log, [m, rows]) => PL.update(log, health(rows), T0 + m * M), null);
// every file under a folder, relative
const tree = (d) => (fs.existsSync(d) ? fs.readdirSync(d, { recursive: true }).filter((f) => fs.statSync(path.join(d, f)).isFile()).map((f) => f.replace(/\\/g, "/")).sort() : []);

test("nights run noon to noon, Central", () => {
  assert.deepStrictEqual([T0, Date.parse("2026-12-12T17:59:00Z"), Date.parse("2026-12-12T18:00:00Z"), Date.parse("2026-12-12T05:30:00Z")].map(OC.nightOf),
    ["2026-12-11", "2026-12-11", "2026-12-12", "2026-12-11"]);
});

test("trigger: red for 15 minutes in a row; amber, a red that went amber, and a fixed row never", () => {
  const dir = fs.mkdtempSync(path.join(tmp, "t-"));
  const st = OC.makeStore({ dir });
  const red = { "Family apps / Picks": "bad" };
  let log = logOf([[0, red], [5, { "Family apps / Picks": "warn" }], [10, red], [20, red]]);
  assert.strictEqual(st.due(PL.list(log), T0 + 24 * M), null, "red again since minute 10: 14 minutes is not enough");
  assert.strictEqual(st.due(PL.list(log), T0 + 25 * M).row, "Picks");
  log = logOf([[0, red], [20, { "Family apps / Picks": "warn" }]]);
  assert.strictEqual(st.due(PL.list(log), T0 + 30 * M), null, "red, but amber now");
  log = logOf([[0, { "Machine / Disk C:": "warn" }], [40, { "Machine / Disk C:": "warn" }]]);
  assert.strictEqual(st.due(PL.list(log), T0 + 40 * M), null, "amber only");
  log = logOf([[0, red], [20, {}]]);
  assert.strictEqual(st.due(PL.list(log), T0 + 25 * M), null, "fixed");
});

test("at most 3 a night, one per problem; the next night starts at noon; the report folder is the only place written", () => {
  const dir = fs.mkdtempSync(path.join(tmp, "n-"));
  fs.writeFileSync(path.join(dir, "health.json"), "{}");
  const before = tree(dir);
  const st = OC.makeStore({ dir });
  const rows = Object.fromEntries(["Picks", "Ride", "Chores", "Recipes"].map((n) => [`Family apps / ${n}`, "bad"]));
  const problems = PL.list(logOf([[0, rows], [20, rows]]));
  const ids = [];
  for (let k = 0; k < 4; k++) { const { job } = st.claim({ problems, now: T0 + (20 + k) * M }); if (job) ids.push(job.id); }
  assert.strictEqual(ids.length, 3);
  // a fake runner answers: two reports and one failure (a report with a secret in it gets scrubbed)
  assert.deepStrictEqual(st.results({ id: ids[0], report: "## What broke\nPicks crashed.\npassword=hunter2 token: abcdefabcdefabcdefabcdefabcdefabcdef12 alex@example.com" }, T0 + 30 * M), { ok: true, result: "done" });
  assert.deepStrictEqual(st.results({ id: ids[1], report: "## What broke\nRide." }, T0 + 30 * M), { ok: true, result: "done" });
  assert.deepStrictEqual(st.results({ id: ids[2], error: "claude exited 1" }, T0 + 30 * M), { ok: true, result: "failed" });
  assert.strictEqual(st.results({ id: ids[0], report: "again" }, T0 + 31 * M).status, 409);
  assert.strictEqual(st.results({ id: "../../x", report: "## What broke" }, T0 + 31 * M).status, 404);
  const txt = st.list(T0 + 31 * M).find((r) => r.id === ids[0]).text;
  assert.doesNotMatch(txt, /hunter2|abcdefabcdef|alex@example/);
  assert.match(txt, /password=\[hidden\]/);
  // still the same night at 11:59 the next morning; the next night from noon, and a done problem is not asked again
  assert.strictEqual(st.claim({ problems, now: Date.parse("2026-12-12T17:59:00Z") }).job, null);
  const next = st.claim({ problems, now: Date.parse("2026-12-12T18:01:00Z") }).job;
  assert.strictEqual(next.problem.row, "Recipes");
  assert.strictEqual(st.claim({ problems, now: Date.parse("2026-12-12T18:02:00Z") }).job, null, "all four have one now");
  // a claim nobody answers counts as failed after 30 minutes
  assert.strictEqual(st.list(Date.parse("2026-12-12T18:40:00Z")).find((r) => r.id === next.id).status, "failed");
  // written: the state file and the reports in oncall\, nothing else
  const added = tree(dir).filter((f) => !before.includes(f));
  assert.deepStrictEqual(added, ["oncall.json", ...ids.slice(0, 2).map((id) => `oncall/${id}.md`).sort()]);
  // marks
  assert.deepStrictEqual(st.mark(ids[0], true), { ok: true, useful: true });
  assert.strictEqual(st.mark(ids[0], "yes").status, 400);
  assert.strictEqual(st.list(T0 + 40 * M).find((r) => r.id === ids[0]).useful, true);
});

test("routes: the runner's token for claim / results; Alex only for the list and the marks; the Tech page shows reports", async () => {
  const red = { "Family apps / Picks": "bad", "Machine / Internet": "ok" };
  const now = Date.now();
  let log = PL.update(null, health(red), now - 30 * M);
  log = PL.update(log, health(red), now - 5 * M);
  fs.mkdirSync(path.dirname(process.env.PROBLEM_LOG_FILE), { recursive: true });
  fs.writeFileSync(process.env.PROBLEM_LOG_FILE, JSON.stringify(log));
  const apps = path.join(tmp, "apps");
  for (const d of ["Picks", "Picks-Core", "Ride", ".git"]) fs.mkdirSync(path.join(apps, d), { recursive: true });
  const { app } = require("../src/server");
  app.locals.appsRoot = apps;
  app.locals.timelineSources = async () => ({ events: [{ kind: "merge", at: iso(now - 2 * 3600e3), title: "Picks: tweak", apps: ["Picks"] }], status: {} });
  const srv = app.listen(0);
  await new Promise((r) => srv.once("listening", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const post = (url, body, headers = {}) => fetch(base + url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  try {
    assert.strictEqual((await post("/_hub/oncall/runner/claim", {})).status, 401);
    assert.strictEqual((await post("/_hub/oncall/runner/claim", {}, { "X-Runner-Token": "nope" })).status, 401);
    const token = fs.readFileSync(path.join(process.env.INBOX_DIR, "inbox-runner-token.txt"), "utf8").trim();
    const R = { "X-Runner-Token": token };
    const { job } = await (await post("/_hub/oncall/runner/claim", {}, R)).json();
    assert.strictEqual(job.problem.row, "Picks");
    assert.deepStrictEqual(job.apps, ["Picks"]);
    assert.deepStrictEqual([job.timeline.cause.kind, job.timeline.before.map((e) => e.title)], ["ours", ["Picks: tweak"]]);
    assert.strictEqual((await (await post("/_hub/oncall/runner/claim", {}, R)).json()).job, null, "one per problem");
    assert.strictEqual((await post("/_hub/oncall/runner/results", { id: job.id, report: "## What broke\nx" }, R)).status, 200);
    assert.strictEqual((await fetch(`${base}/_hub/oncall`, { headers: KID })).status, 403);
    assert.strictEqual((await post(`/_hub/oncall/${job.id}/useful`, { useful: true }, KID)).status, 403);
    assert.strictEqual((await post(`/_hub/oncall/${job.id}/useful`, { useful: false }, ALEX)).status, 200);
    const list = await (await fetch(`${base}/_hub/oncall`, { headers: ALEX })).json();
    assert.deepStrictEqual(list.reports.map((r) => [r.row, r.status, r.useful, r.text]), [["Picks", "done", false, "## What broke\nx"]]);
    const page = await (await fetch(`${base}/tech/`, { headers: ALEX })).text();
    assert.match(page, /\/_hub\/oncall/);
    assert.match(page, /On-call reports/);
  } finally { srv.close(); }
});
