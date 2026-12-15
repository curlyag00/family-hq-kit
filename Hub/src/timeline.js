/*
 * timeline.js - "Is it me?" step 1 (2026-12-12): each Tech problem from the problem log (src/problemlog.js) next to everything that
 * happened in the 24 hours before it, and a likely cause. Rules only, no Claude.
 *
 * What happened, from four places (each optional: a missing one is named in `sources`, never an error):
 *   merges     commits on main (first parent) with the top-level folders they touched: `git log` in C:\Apps, cached 5 minutes
 *   updates    C:\Apps\logs\auto-update.log result lines (updated / failed / rolled-back), written in household time
 *   fixer      Hub\data\nightly-fix.json (the last run only: what it fixed or could not fix)
 *   windows    Windows Update installs and boots, handed over by the collector and kept in the problem log
 *
 * Likely cause (cause()):
 *   outside   the row itself is the internet, the UPS or power, or the internet / UPS row was a problem when this one started
 *   otherwise the event CLOSEST before the start within 24 h wins: a merge that touched this row's app (or family-core / access /
 *             shared, which every app loads) = "our change"; an auto-update or a fixer run that changed something = "nightly update";
 *             a Windows Update install or a boot = "Windows". Nothing in 24 h = "not clear".
 * Which app a row is: a touched folder name that is one of the row's words, or two neighbouring words run together ("Smart Home").
 */
const { execFile } = require("child_process");
const fs = require("fs");
const path = require("path");

const WINDOW_H = 24;
const SHARED_DIRS = ["family-core", "access", "shared"];
const OUTSIDE_ROW = /^machine \/ (internet|ups)$|\bpower\b|\binternet\b|\bups\b/i;
const CAUSES = {
  ours: "Our change",
  nightly: "Nightly update",
  windows: "Windows",
  outside: "Outside (power, internet)",
  unclear: "Not clear",
};

// ---- household time -> ISO (the auto-update log writes local time with no zone)
const TZ = "America/Chicago";
function offsetMin(ms) {
  const p = {};
  for (const x of new Intl.DateTimeFormat("en-US", { timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(ms))) p[x.type] = x.value;
  return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - ms) / 60000;
}
function localToIso(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(String(s));
  if (!m) return null;
  const naive = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  let ms = naive - offsetMin(naive) * 60000;
  ms = naive - offsetMin(ms) * 60000;   // second pass settles the DST edge
  return new Date(ms).toISOString();
}

// ---- the four sources (parsers are pure; readers take paths / a runner so tests feed fixtures)
// `git log --first-parent --format=@@%H%x09%cI%x09%s --name-only`
function parseGitLog(text) {
  const out = [];
  let cur = null;
  for (const line of String(text || "").split(/\r?\n/)) {
    if (line.startsWith("@@")) {
      const [sha, at, ...subj] = line.slice(2).split("\t");
      if (!Number.isFinite(Date.parse(at))) { cur = null; continue; }
      cur = { kind: "merge", at: new Date(Date.parse(at)).toISOString(), sha: sha.slice(0, 12), title: subj.join("\t").slice(0, 160), apps: [] };
      out.push(cur);
    } else if (cur && line.trim()) {
      const top = line.trim().replace(/\\/g, "/").split("/")[0];
      if (line.includes("/") && top && !cur.apps.includes(top)) cur.apps.push(top);
    }
  }
  return out;
}
function parseAutoUpdate(text) {
  const out = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) (.+?) : (updated|failed|rolled-back)\b(.*)$/.exec(line.trim());
    if (!m) continue;
    const at = localToIso(m[1]);
    if (at) out.push({ kind: "update", at, title: `${m[2]}: ${m[3]}${m[4] ? " " + m[4].trim() : ""}`.slice(0, 160), action: m[3] });
  }
  return out;
}
function fixerEvents(nf) {
  if (!nf || !Number.isFinite(Date.parse(nf.at)) || nf.dry_run) return [];
  const fixed = Array.isArray(nf.fixed) ? nf.fixed : [];
  if (!fixed.length) return [];
  return [{ kind: "fixer", at: new Date(Date.parse(nf.at)).toISOString(), title: `Nightly fixer: ${fixed.join("; ")}`.slice(0, 200) }];
}
function windowsEvents(machine) {
  const m = machine || {};
  return [
    ...(Array.isArray(m.updates) ? m.updates : []).map((u) => ({ kind: "windows", at: u.at, title: `Windows Update installed: ${u.title}`.slice(0, 200) })),
    ...(Array.isArray(m.boots) ? m.boots : []).map((b) => ({ kind: "boot", at: b, title: "The HQ PC started (reboot)" })),
  ];
}

// ---- which app a row is
const words = (s) => String(s || "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
function rowMatchesDir(problem, dir) {
  const d = String(dir).toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!d) return false;
  const w = words(problem.row);
  if (w.includes(d)) return true;
  for (let i = 0; i + 1 < w.length; i++) if (w[i] + w[i + 1] === d) return true;
  return false;
}
function touches(problem, merge) {
  if (merge.apps.some((a) => SHARED_DIRS.includes(a)) && problem.group === "Family apps") return true;
  return merge.apps.some((a) => rowMatchesDir(problem, a));
}

// ---- the rule
const isOutside = (p) => OUTSIDE_ROW.test(`${p.group} / ${p.row}`) || OUTSIDE_ROW.test(p.row);
function before(problem, events) {
  const s = Date.parse(problem.start), from = s - WINDOW_H * 3600e3;
  return events.filter((e) => { const t = Date.parse(e.at); return t >= from && t <= s; }).sort((a, b) => b.at.localeCompare(a.at));
}
function cause(problem, events, problems = []) {
  if (isOutside(problem)) return { kind: "outside", label: CAUSES.outside, why: `${problem.row} is outside the house's own setup` };
  const s = Date.parse(problem.start);
  const o = problems.find((q) => q !== problem && isOutside(q) && Date.parse(q.start) <= s && (!q.end || Date.parse(q.end) >= s));
  if (o) return { kind: "outside", label: CAUSES.outside, why: `${o.row} was a problem when this started` };
  for (const e of before(problem, events)) {
    if (e.kind === "merge" && touches(problem, e)) return { kind: "ours", label: CAUSES.ours, why: e.title, at: e.at };
    if (e.kind === "update" || e.kind === "fixer") return { kind: "nightly", label: CAUSES.nightly, why: e.title, at: e.at };
    if (e.kind === "windows" || e.kind === "boot") return { kind: "windows", label: CAUSES.windows, why: e.title, at: e.at };
  }
  return { kind: "unclear", label: CAUSES.unclear, why: "nothing changed in the 24 hours before" };
}

// The view: problems from the last `days` days, newest first, each with the events before it and its likely cause.
function build({ problems, events, days = 14, now = Date.now(), max = 100 }) {
  const from = now - days * 86400e3;
  const list = problems.filter((p) => Date.parse(p.start) >= from || !p.end || Date.parse(p.end) >= from).slice(0, max);
  return list.map((p) => ({ ...p, cause: cause(p, events, problems), before: before(p, events).slice(0, 20) }));
}

// ---- the live readers (the hub's route)
const ROOT = path.join(__dirname, "..", "..");
function makeSources({ root = ROOT, dataDir = path.join(__dirname, "..", "data"), runGit, readFile = (f) => fs.readFileSync(f, "utf8") } = {}) {
  const git = runGit || ((args) => new Promise((resolve, reject) =>
    execFile("git", ["-C", root, ...args], { timeout: 8000, maxBuffer: 4e6, windowsHide: true }, (err, out) => (err ? reject(err) : resolve(out)))));
  let gitCache = { at: 0, events: [], error: null };
  return async function sources(sinceMs, now = Date.now()) {
    const status = {};
    let events = [];
    if (now - gitCache.at > 5 * 60e3) {
      try {
        const out = await git(["log", "main", "--first-parent", `--since=${new Date(sinceMs).toISOString()}`, "--format=@@%H%x09%cI%x09%s", "--name-only"]);
        gitCache = { at: now, events: parseGitLog(out), error: null };
      } catch (e) { gitCache = { at: now, events: [], error: String(e.message || e).split("\n")[0].slice(0, 120) }; }
    }
    events.push(...gitCache.events);
    status.merges = gitCache.error ? `could not read git: ${gitCache.error}` : `${gitCache.events.length} merge(s)`;
    try { const a = parseAutoUpdate(readFile(path.join(root, "logs", "auto-update.log"))); events.push(...a); status.updates = `${a.length} result line(s)`; }
    catch { status.updates = "no auto-update.log"; }
    try { const f = fixerEvents(JSON.parse(readFile(path.join(dataDir, "nightly-fix.json")).replace(/^\uFEFF/, ""))); events.push(...f); status.fixer = f.length ? "last run changed something" : "last run changed nothing"; }
    catch { status.fixer = "no nightly-fix.json"; }
    return { events, status };
  };
}

module.exports = { WINDOW_H, CAUSES, localToIso, parseGitLog, parseAutoUpdate, fixerEvents, windowsEvents, rowMatchesDir, touches, before, cause, build, makeSources };
