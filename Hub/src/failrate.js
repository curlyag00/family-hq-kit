// "Is it me?" step 2 (2026-12-12): change failure rate. Of the changes we deploy (main's first-parent commits that touched app
// code, counted when refs/deployed/main moved past them), what share were followed within 24 h by a Tech problem in the same app?
// Shown per month on the Timeline page next to the 0-15% band that professional teams count as good, with the apps and kinds of
// change behind most of the trouble. Under 10 deploys in a month = "not enough yet". Plain rules, no AI.
//
// When a change went live: the reflog of refs/deployed/main (scripts\deploy\run.js now creates it with --create-reflog; once the
// reflog file exists every later `git update-ref` appends to it). Changes older than the first reflog entry, or every change when
// there is no reflog yet, use their merge time and are marked `estimated`.
"use strict";
const { execFile } = require("child_process");
const path = require("path");
const timeline = require("./timeline");

const WINDOW_H = 24;
const MIN_DEPLOYS = 10;
const GOOD_MAX = 15;          // percent: 0-15% is the band professional teams count as good
const MONTHS = 6;             // the problem log keeps 180 days
const TZ = "America/Chicago";

const monthOf = (iso) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit" }).format(new Date(iso)); // "2026-12"
const monthName = (m) => new Date(`${m}-15T12:00:00Z`).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

// Docs and notes can't break an app: a change counts only if it touched something else under an app folder.
function isCode(file) {
  const f = String(file).trim().replace(/\\/g, "/");
  if (!f.includes("/")) return false;
  if (/\.md$/i.test(f) || /(^|\/)docs\//i.test(f)) return false;
  return true;
}
// `git log main --first-parent --format=@@%H%x09%cI%x09%s --name-only` -> newest first, with the full sha and whether code changed.
function parseChanges(text) {
  const out = [];
  let cur = null;
  for (const line of String(text || "").split(/\r?\n/)) {
    if (line.startsWith("@@")) {
      const [sha, at, ...subj] = line.slice(2).split("\t");
      if (!Number.isFinite(Date.parse(at))) { cur = null; continue; }
      cur = { sha, at: new Date(Date.parse(at)).toISOString(), title: subj.join("\t").slice(0, 160), apps: [], code: false };
      out.push(cur);
    } else if (cur && line.trim()) {
      const top = line.trim().replace(/\\/g, "/").split("/")[0];
      if (isCode(line)) { cur.code = true; if (!cur.apps.includes(top)) cur.apps.push(top); }
    }
  }
  return out;
}
// `git log -g --date=iso-strict --format=%H%x09%gd refs/deployed/main` -> oldest first [{ sha, at }]
function parseReflog(text) {
  const out = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = /^([0-9a-f]{7,40})\t.*@\{([^}]+)\}\s*$/.exec(line.trim());
    if (m && Number.isFinite(Date.parse(m[2]))) out.push({ sha: m[1], at: new Date(Date.parse(m[2])).toISOString() });
  }
  return out.reverse();
}
// Who made the change, from the merge title.
function kindOf(title) {
  const t = String(title || "");
  if (/\bduet\//i.test(t)) return "Claude Duet";
  if (/\bovernight\//i.test(t)) return "Overnight runner";
  return "By hand";
}

// Each code change that is live, with the time it went live. `changes` newest first; `reflog` oldest first.
function deploys(changes, reflog, current) {
  const idx = (sha) => changes.findIndex((c) => sha && (c.sha.startsWith(sha) || sha.startsWith(c.sha)));
  const entries = reflog.length ? reflog : (current ? [{ sha: current, at: null }] : []);
  const out = [];
  const seen = new Set();
  let prev = -1;   // index of the entry before (newer side is smaller)
  for (let k = 0; k < entries.length; k++) {
    const i = idx(entries[k].sha);
    if (i < 0) {
      // deployed before the oldest change we read: everything we read went live later
      const oldest = changes.length && Date.parse(changes[changes.length - 1].at);
      if (prev < 0 && entries[k].at && oldest && Date.parse(entries[k].at) < oldest) prev = changes.length;
      continue;
    }
    const first = prev < 0;
    // first entry: everything at or below it (older) is live, time unknown -> its own merge time
    const lo = i, hi = first ? changes.length - 1 : prev - 1;   // a rollback (i >= prev) puts nothing new live
    for (let j = lo; j <= hi; j++) {
      const c = changes[j];
      if (!c.code || seen.has(c.sha)) continue;
      seen.add(c.sha);
      const estimated = first && (j !== i || !entries[k].at);
      out.push({ ...c, deployed_at: estimated ? c.at : entries[k].at, estimated, kind: kindOf(c.title) });
    }
    prev = first ? i : Math.min(prev, i);
  }
  return out.sort((a, b) => b.deployed_at.localeCompare(a.deployed_at));
}

// A deploy failed when a problem in an app it touched started within 24 h after it went live. Outside problems (internet, UPS,
// power) never count.
function failures(dep, problems) {
  const d = Date.parse(dep.deployed_at), to = d + WINDOW_H * 3600e3;
  return problems.filter((p) => {
    const s = Date.parse(p.start);
    if (!(s > d && s <= to)) return false;
    if (timeline.cause(p, [], []).kind === "outside") return false;
    return timeline.touches(p, dep);
  });
}

function summarize({ changes, reflog = [], current = null, problems = [], now = Date.now(), months = MONTHS }) {
  const all = deploys(changes, reflog, current);
  const thisMonth = monthOf(new Date(now).toISOString());
  const keep = new Set();
  for (let k = 0; k < months; k++) {
    const d = new Date(now); d.setUTCDate(15); d.setUTCMonth(d.getUTCMonth() - k);
    keep.add(monthOf(d.toISOString()));
  }
  const rows = all.filter((d) => keep.has(monthOf(d.deployed_at))).map((d) => {
    const f = failures(d, problems);
    return { ...d, failed: f.length > 0, problems: f.map((p) => ({ row: p.row, group: p.group, start: p.start, colour: p.colour })) };
  });
  const byMonth = new Map();
  for (const r of rows) {
    const m = monthOf(r.deployed_at);
    if (!byMonth.has(m)) byMonth.set(m, { month: m, name: monthName(m), deploys: 0, failed: 0, estimated: 0 });
    const b = byMonth.get(m); b.deploys++; if (r.failed) b.failed++; if (r.estimated) b.estimated++;
  }
  const monthsOut = [...byMonth.values()].sort((a, b) => b.month.localeCompare(a.month)).map((b) => {
    const rate = b.deploys ? Math.round((b.failed / b.deploys) * 100) : null;
    const enough = b.deploys >= MIN_DEPLOYS;
    return { ...b, partial: b.month === thisMonth, rate: enough ? rate : null, band: !enough ? "not_enough" : rate <= GOOD_MAX ? "good" : "high",
      words: !enough ? `not enough yet (${b.deploys} deploy${b.deploys === 1 ? "" : "s"}, ${MIN_DEPLOYS} needed)`
        : `${rate}%: ${b.failed} of ${b.deploys} deploys were followed by a problem within a day (${rate <= GOOD_MAX ? "inside" : "above"} the 0-${GOOD_MAX}% band)` };
  });
  // behind most of the trouble: over all months shown
  const tally = (keyOf) => {
    const t = new Map();
    for (const r of rows) for (const k of keyOf(r)) {
      const x = t.get(k) || { name: k, deploys: 0, failed: 0 };
      x.deploys++; if (r.failed) x.failed++; t.set(k, x);
    }
    return [...t.values()].filter((x) => x.failed > 0).sort((a, b) => b.failed - a.failed || b.failed / b.deploys - a.failed / a.deploys || a.name.localeCompare(b.name)).slice(0, 5);
  };
  const appsOf = (r) => (r.failed ? r.apps.filter((a) => r.problems.some((p) => timeline.touches(p, { apps: [a] }))) : r.apps);
  return {
    good_max: GOOD_MAX, min_deploys: MIN_DEPLOYS, window_h: WINDOW_H,
    months: monthsOut,
    apps: tally(appsOf),
    kinds: tally((r) => [r.kind]),
    recent_failed: rows.filter((r) => r.failed).slice(0, 10).map((r) => ({ title: r.title, deployed_at: r.deployed_at, estimated: r.estimated, kind: r.kind, apps: r.apps, problems: r.problems })),
    estimated: rows.some((r) => r.estimated),
  };
}

// ---- the live reader (the hub's route); cached 1 h, errors named
const ROOT = path.join(__dirname, "..", "..");
function makeSource({ root = ROOT, runGit } = {}) {
  const git = runGit || ((args) => new Promise((resolve, reject) =>
    execFile("git", ["-C", root, ...args], { timeout: 15000, maxBuffer: 16e6, windowsHide: true }, (err, out) => (err ? reject(err) : resolve(out)))));
  let cache = { at: 0, value: null };
  return async function source(now = Date.now()) {
    if (cache.value && now - cache.at < 3600e3) return cache.value;
    const status = {};
    let changes = [], reflog = [], current = null;
    const since = new Date(now - (MONTHS * 31 + 2) * 86400e3).toISOString();
    try {
      changes = parseChanges(await git(["log", "main", "--first-parent", `--since=${since}`, "--format=@@%H%x09%cI%x09%s", "--name-only"]));
      status.changes = `${changes.filter((c) => c.code).length} code change(s) on main`;
    } catch (e) { status.changes = `could not read git: ${String(e.message || e).split("\n")[0].slice(0, 120)}`; }
    try { reflog = parseReflog(await git(["log", "-g", "--date=iso-strict", "--format=%H%x09%gd", "refs/deployed/main"])); } catch { reflog = []; }
    if (!reflog.length) { try { current = String(await git(["rev-parse", "refs/deployed/main"])).trim() || null; } catch { current = null; } }
    status.deploys = reflog.length ? `${reflog.length} deploy record(s) since ${reflog[0].at.slice(0, 10)}`
      : current ? "no deploy record yet: deploy times are merge times until the next deploy" : "no refs/deployed/main";
    cache = { at: now, value: { changes, reflog, current, status } };
    return cache.value;
  };
}

module.exports = { WINDOW_H, MIN_DEPLOYS, GOOD_MAX, isCode, parseChanges, parseReflog, kindOf, deploys, failures, summarize, makeSource };
