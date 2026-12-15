/* "Is it me?" step 1 (2026-12-12): the problem log across collector runs (fixture health files), the sources' parsers, the
   likely-cause rules one cause at a time, and the Alex-only Timeline route. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubtimeline-"));
process.env.HEALTH_FILE = path.join(tmp, "health.json");
process.env.MEDIA_FILE = path.join(tmp, "media.json");
process.env.CALENDAR_KEY_FILE = path.join(tmp, "no-key.json");
process.env.INBOX_DIR = path.join(tmp, "inbox");
const PL = require("../src/problemlog");
const TL = require("../src/timeline");

const ALEX = { headers: { "Cf-Access-Authenticated-User-Email": "alex@example.com" } };
const KID = { headers: { "Cf-Access-Authenticated-User-Email": "kid@example.com" } };
const T0 = Date.parse("2026-12-10T14:00:00Z");
const min = (n) => T0 + n * 60e3;
const iso = (ms) => new Date(ms).toISOString();
// a health.json the way health-collect.ps1 writes it: groups of rows; extra = { "Group / Row": status }
function health(rows = {}, more = {}) {
  const groups = {};
  for (const [k, status] of Object.entries(rows)) {
    const [g, n] = k.split(" / ");
    (groups[g] = groups[g] || []).push({ name: n, status, detail: `${n} is ${status}`, ha: false });
  }
  return { at: "x", groups: Object.entries(groups).map(([name, items]) => ({ name, items })), ...more };
}

test("problem log: opened on red / amber, closed on the first OK run, colour is the worst seen, across real files with a BOM", () => {
  const hf = path.join(tmp, "runs", "health.json");
  fs.mkdirSync(path.dirname(hf), { recursive: true });
  const runAt = (n, rows, more) => { fs.writeFileSync(hf, "﻿" + JSON.stringify(health(rows, more))); return PL.run(hf, undefined, min(n)); };
  let log = runAt(0, { "Family apps / Picks": "ok", "Machine / Disk C:": "ok" });
  assert.deepStrictEqual([Object.keys(log.open), log.closed, log.last_run], [[], [], iso(min(0))]);
  log = runAt(5, { "Family apps / Picks": "bad", "Machine / Disk C:": "warn" });
  assert.deepStrictEqual(Object.values(log.open).map((p) => [p.row, p.colour, p.start]).sort(), [["Disk C:", "amber", iso(min(5))], ["Picks", "red", iso(min(5))]]);
  log = runAt(10, { "Family apps / Picks": "bad", "Machine / Disk C:": "bad" });
  assert.strictEqual(log.open["Machine / Disk C:"].colour, "red", "amber that turned red");
  log = runAt(15, { "Family apps / Picks": "ok", "Machine / Disk C:": "warn" });
  assert.deepStrictEqual(log.closed.map((p) => [p.row, p.start, p.end, p.colour]), [["Picks", iso(min(5)), iso(min(15)), "red"]]);
  assert.strictEqual(log.open["Machine / Disk C:"].colour, "red", "still red once back to amber");
  log = runAt(20, { "Family apps / Picks": "ok" });   // the row is gone from this run: closed too
  assert.deepStrictEqual(log.closed.map((p) => p.row), ["Picks", "Disk C:"]);
  assert.ok(fs.existsSync(path.join(path.dirname(hf), "problem-log.json")), "written next to health.json");
  assert.ok(!fs.existsSync(path.join(path.dirname(hf), "problem-log.json.tmp")));
  assert.deepStrictEqual(PL.list(log).map((p) => [p.row, p.end != null]).sort(), [["Disk C:", true], ["Picks", true]]);
});

test("problem log: a row back within 10 minutes reopens the same problem; later it is a new one", () => {
  let log = PL.update(null, health({ "Media / Plex": "bad" }), min(0));
  log = PL.update(log, health({ "Media / Plex": "ok" }), min(5));
  log = PL.update(log, health({ "Media / Plex": "bad" }), min(10));
  assert.deepStrictEqual([Object.keys(log.open), log.closed.length, log.open["Media / Plex"].start], [["Media / Plex"], 0, iso(min(0))]);
  log = PL.update(log, health({ "Media / Plex": "ok" }), min(15));
  log = PL.update(log, health({}), min(20));
  log = PL.update(log, health({ "Media / Plex": "warn" }), min(30));
  assert.deepStrictEqual([log.closed.length, log.open["Media / Plex"].start, log.open["Media / Plex"].colour], [1, iso(min(30)), "amber"]);
});

test("problem log: after a gap in the runs a fixed problem closes at the last run that saw it (marked a guess)", () => {
  let log = PL.update(null, health({ "Backups / Restic": "bad" }), min(0));
  log = PL.update(log, health({ "Backups / Restic": "bad" }), min(5));
  log = PL.update(log, health({}), min(5 + 120));
  assert.deepStrictEqual([log.closed[0].end, log.closed[0].end_guess], [iso(min(5)), true]);
});

test("problem log: PowerShell's one-item arrays, junk input, machine events deduped, old entries pruned", () => {
  const ps = { groups: { name: "Machine", items: { name: "UPS", status: "bad", detail: "on battery" } },
    machine_events: { boot: "2026-12-10T08:00:00-06:00", updates: { at: "2026-12-10T03:10:00-06:00", title: "KB5050 cumulative" } } };
  let log = PL.update(PL.empty(), ps, min(0));
  assert.deepStrictEqual(Object.keys(log.open), ["Machine / UPS"]);
  log = PL.update(log, { ...ps, machine_events: { boot: "2026-12-10T08:00:40-06:00", updates: [{ at: "2026-12-10T03:10:00-06:00", title: "KB5050 cumulative" }] } }, min(5));
  assert.deepStrictEqual(log.machine, { boots: ["2026-12-10T14:00:00.000Z"], updates: [{ at: "2026-12-10T09:10:00.000Z", title: "KB5050 cumulative" }] }, "same boot within 2 min, same update: once");
  assert.deepStrictEqual(Object.keys(PL.update(log, null, min(10)).open), [], "a run with no rows closes what was open");
  const old = { ...PL.empty(), closed: [{ key: "a / b", row: "b", group: "a", start: "2026-01-01T00:00:00Z", end: "2026-01-01T01:00:00Z", colour: "red" }], machine: { boots: ["2026-01-01T00:00:00Z"], updates: [] } };
  const pruned = PL.update(old, health({}), min(0));
  assert.deepStrictEqual([pruned.closed.length, pruned.machine.boots.length], [0, 0]);
  assert.deepStrictEqual(PL.read(path.join(tmp, "nope.json")), PL.empty(), "no file yet");
});

test("parsers: git log with folders, auto-update log in household time (both sides of DST), the fixer's last run", () => {
  const git = ["@@abc123def4567890\t2026-12-10T07:30:00-06:00\tPicks: new line source (#210)", "Picks/src/lines.js", "Picks/test/lines.test.js", "",
    "@@fff000\t2026-12-10T05:00:00-06:00\tShared: nav tweak", "family-core/nav.js", "README.md", "", "@@bad\tnot-a-date\tx", "Hub/x.js"].join("\n");
  assert.deepStrictEqual(TL.parseGitLog(git), [
    { kind: "merge", at: "2026-12-10T13:30:00.000Z", sha: "abc123def456", title: "Picks: new line source (#210)", apps: ["Picks"] },
    { kind: "merge", at: "2026-12-10T11:00:00.000Z", sha: "fff000", title: "Shared: nav tweak", apps: ["family-core"] },
  ]);
  const au = ["2026-12-10 02:31:05 cloudflared : updated 2025.11.1 -> 2025.12.0 ", "2026-12-10 02:31:00 checking cloudflared", "2026-07-10 02:40:00 Tdarr : failed 2.1 -> 2.2 download timed out", "garbage"].join("\r\n");
  assert.deepStrictEqual(TL.parseAutoUpdate(au).map((e) => [e.at, e.action]), [["2026-12-10T08:31:05.000Z", "updated"], ["2026-07-10T07:40:00.000Z", "failed"]]);
  assert.strictEqual(TL.localToIso("2026-03-08 03:30:00"), "2026-03-08T08:30:00.000Z", "just after spring-forward");
  assert.strictEqual(TL.localToIso("nope"), null);
  assert.deepStrictEqual(TL.fixerEvents({ at: "2026-12-10T03:00:00-06:00", fixed: ["put back the grant on Hub\\data"], still: [] }).map((e) => e.kind), ["fixer"]);
  assert.deepStrictEqual(TL.fixerEvents({ at: "2026-12-10T03:00:00-06:00", fixed: [], still: ["x"] }), [], "a run that changed nothing is not a cause");
  assert.deepStrictEqual(TL.fixerEvents({ at: "2026-12-10T03:00:00-06:00", dry_run: true, fixed: ["x"] }), []);
});

// ---- the classifier, one cause at a time
const P = (row, start, group = "Family apps", extra = {}) => ({ key: `${group} / ${row}`, group, row, start: iso(start), end: null, colour: "red", ...extra });
const merge = (at, apps, title = "a merge") => ({ kind: "merge", at: iso(at), title, apps });
test("cause: our change = a merge that touched this row's app (or a shared folder) in the 24 h before", () => {
  const ev = [merge(min(-90), ["Picks"], "Picks: new line source")];
  assert.deepStrictEqual(TL.cause(P("Picks sports (PicksSports service)", min(0)), ev), { kind: "ours", label: "Our change", why: "Picks: new line source", at: iso(min(-90)) });
  assert.strictEqual(TL.cause(P("Smart Home snapshot", min(0)), [merge(min(-30), ["SmartHome"])]).kind, "ours", "two words run together");
  assert.strictEqual(TL.cause(P("Household assistant", min(0)), [merge(min(-30), ["family-core"])]).kind, "ours", "family-core touches every app");
  assert.strictEqual(TL.cause(P("Restic", min(0), "Backups"), [merge(min(-30), ["family-core"])]).kind, "unclear", "but not the backups");
  assert.strictEqual(TL.cause(P("Assistant runner (Claude login)", min(0)), [merge(min(-30), ["Run"])]).kind, "unclear", "'Run' is not 'runner'");
  assert.strictEqual(TL.cause(P("Picks", min(0)), [merge(min(-25 * 60), ["Picks"])]).kind, "unclear", "older than 24 h");
  assert.strictEqual(TL.cause(P("Picks", min(0)), [merge(min(5), ["Picks"])]).kind, "unclear", "after the start is not a cause");
});
test("cause: nightly update = an auto-update result or a fixer run that changed something", () => {
  const au = TL.parseAutoUpdate("2026-12-10 02:31:05 cloudflared : updated 2025.11.1 -> 2025.12.0");
  assert.deepStrictEqual(TL.cause(P("Cloudflare tunnel (apps, picks, turf...)", Date.parse("2026-12-10T09:00:00Z"), "Infrastructure"), au).kind, "nightly");
  const fx = TL.fixerEvents({ at: "2026-12-10T08:00:00Z", fixed: ["re-ran the tests"] });
  assert.deepStrictEqual(TL.cause(P("Games", Date.parse("2026-12-10T08:20:00Z")), fx).label, "Nightly update");
});
test("cause: Windows = a Windows Update install or a reboot", () => {
  const ev = TL.windowsEvents({ updates: [{ at: iso(min(-200)), title: "KB5050" }], boots: [iso(min(-12))] });
  assert.deepStrictEqual(TL.cause(P("Plex", min(0), "Media"), ev), { kind: "windows", label: "Windows", why: "The HQ PC started (reboot)", at: iso(min(-12)) });
  assert.strictEqual(TL.cause(P("Plex", min(0), "Media"), ev.slice(0, 1)).why, "Windows Update installed: KB5050");
});
test("cause: outside = the internet / UPS row itself, or open when this one started; it beats everything else", () => {
  const ev = [merge(min(-5), ["Hub"])];
  assert.strictEqual(TL.cause(P("Internet", min(0), "Machine"), ev).kind, "outside");
  assert.strictEqual(TL.cause(P("UPS", min(0), "Machine"), ev).kind, "outside");
  const net = P("Internet", min(-20), "Machine", { end: iso(min(30)), colour: "amber" });
  const hub = P("Family Apps hub", min(0));
  assert.deepStrictEqual(TL.cause(hub, ev, [net, hub]), { kind: "outside", label: "Outside (power, internet)", why: "Internet was a problem when this started" });
  assert.strictEqual(TL.cause(hub, ev, [{ ...net, end: iso(min(-1)) }, hub]).kind, "ours", "internet back before it started: our merge again");
});
test("cause: the closest event before the start wins; nothing in 24 h = not clear; build() keeps 14 days, newest first", () => {
  const ev = [merge(min(-300), ["Picks"]), ...TL.windowsEvents({ boots: [iso(min(-10))] }), ...TL.parseAutoUpdate("")];
  assert.strictEqual(TL.cause(P("Picks", min(0)), ev).kind, "windows");
  assert.strictEqual(TL.cause(P("Picks", min(0)), []).kind, "unclear");
  const ps = [P("Picks", min(0)), P("Plex", min(-60), "Media"), P("Old", min(-20 * 1440), "Media", { end: iso(min(-20 * 1440 + 30)) })];
  const b = TL.build({ problems: ps, events: ev, days: 14, now: min(60) });
  assert.deepStrictEqual(b.map((p) => [p.row, p.cause.kind, p.before.length]), [["Picks", "windows", 2], ["Plex", "unclear", 1]]);
});

test("/_hub/timeline: Alex only; the logged problems with what came before and the likely cause", async () => {
  process.env.PROBLEM_LOG_FILE = path.join(tmp, "route-log.json");
  const now = Date.now();
  let log = PL.update(null, health({ "Family apps / Picks": "bad" }, { machine_events: { boot: iso(now - 50 * 60e3) } }), now - 40 * 60e3);
  log = PL.update(log, health({}), now - 20 * 60e3);
  fs.writeFileSync(process.env.PROBLEM_LOG_FILE, JSON.stringify(log));
  const { app } = require("../src/server");
  app.locals.timelineSources = async () => ({ events: [merge(now - 3 * 3600e3, ["Picks"], "Picks: tweak")], status: { merges: "1 merge(s)" } });
  const srv = app.listen(0);
  await new Promise((r) => srv.once("listening", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    assert.strictEqual((await fetch(`${base}/_hub/timeline`, KID)).status, 403);
    assert.strictEqual((await fetch(`${base}/_hub/timeline`)).status, 403);
    const r = await (await fetch(`${base}/_hub/timeline`, ALEX)).json();
    assert.strictEqual(r.days, 14);
    assert.deepStrictEqual(r.problems.map((p) => [p.row, p.colour, p.cause.kind, p.before.map((e) => e.kind)]), [["Picks", "red", "windows", ["boot", "merge"]]]);
    assert.match(r.sources.windows, /1 boot/);
    const page = await fetch(`${base}/tech/timeline/`, ALEX);
    assert.strictEqual(page.status, 200);
    assert.match(await page.text(), /Is it me\?/);
    assert.strictEqual((await fetch(`${base}/tech/timeline/`, KID)).status, 403);
  } finally { srv.close(); }
});

test("sources: git read through a runner (cached 5 min), a git failure or a missing file is named, never thrown", async () => {
  const calls = [];
  const files = { [path.join("/r", "logs", "auto-update.log")]: "2026-12-10 02:31:05 Tdarr : rolled-back 2.2 -> 2.1 note" };
  const src = TL.makeSources({ root: "/r", dataDir: "/d", runGit: async (args) => { calls.push(args); return "@@aa\t2026-12-10T07:30:00-06:00\tx\nHub/a.js\n"; },
    readFile: (f) => { if (files[f]) return files[f]; throw new Error("ENOENT"); } });
  let r = await src(min(-1440), min(0));
  assert.deepStrictEqual(r.events.map((e) => e.kind), ["merge", "update"]);
  assert.deepStrictEqual(r.status, { merges: "1 merge(s)", updates: "1 result line(s)", fixer: "no nightly-fix.json" });
  assert.deepStrictEqual(calls[0].slice(0, 3), ["log", "main", "--first-parent"]);
  await src(min(-1440), min(4));
  assert.strictEqual(calls.length, 1, "cached");
  const bad = TL.makeSources({ runGit: async () => { throw new Error("fatal: detected dubious ownership\nmore"); }, readFile: () => { throw new Error("x"); } });
  r = await bad(min(-1440), min(0));
  assert.deepStrictEqual([r.events, r.status.merges], [[], "could not read git: fatal: detected dubious ownership"]);
});
