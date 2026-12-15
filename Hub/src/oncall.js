/*
 * oncall.js - "On-call engineer, trial: incident reports only" (2026-12-12). The hub's half.
 *
 * When a Tech row has been red for 15 minutes (the problem log's red_since, written by health-collect.ps1 through problemlog.js), the
 * hub offers ONE incident-report job for that problem to the Assistant runner (runner\oncall.js), at most 3 a night (noon to noon,
 * Central). The runner gathers the row's app logs, the notes, recent git history and this Timeline entry into a throwaway folder, runs
 * Claude with Read / Grep / Glob on that folder ONLY, and posts the report back. The hub writes it to data\oncall\<id>.md (the report
 * folder) and nowhere else. Shown on the Tech page beside the problem; no push of its own (the 15-minute alert push already said it),
 * no fixes. A two-week trial: Alex marks each report useful / not useful.
 *
 *   runner:  POST /_hub/oncall/runner/claim | /results   (X-Runner-Token = the inbox runner's token, data/inbox-runner-token.txt)
 *   Alex:     GET  /_hub/oncall, POST /_hub/oncall/:id/useful {useful: true|false|null}
 */
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const TZ = "America/Chicago";

const RED_MIN = 15;
const PER_NIGHT = 3;
const PENDING_MIN = 30;           // a claimed job with no answer by then counts as failed (it still used one of the night's 3)
const KEEP_DAYS = 60;
const MAX_REPORT = 16000;
const APP_DIR = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,40}$/;

// The night a time belongs to: noon to noon, Central, named by the evening's date.
function nightOf(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const d = new Date(Date.UTC(+p.year, +p.month - 1, +p.day));
  if (+p.hour < 12) d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

// Remove what must never land in a report: emails, long tokens, key=value secrets.
function scrub(text) {
  return String(text || "")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]")
    .replace(/\b((?:pass(?:word)?|pwd|secret|token|api[_-]?key|key|auth(?:orization)?|cookie|session)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|\S+)/gi, "$1[hidden]")
    .replace(/\bBearer\s+\S+/gi, "Bearer [hidden]")
    .replace(/\b[A-Za-z0-9_\-+/]{32,}={0,2}/g, "[long token]");
}

function makeStore({ dir }) {
  const stateFile = path.join(dir, "oncall.json");
  const reportDir = path.join(dir, "oncall");
  const read = () => { try { const s = JSON.parse(fs.readFileSync(stateFile, "utf8")); return Array.isArray(s.reports) ? s : { reports: [] }; } catch { return { reports: [] }; } };
  const write = (s) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(stateFile + ".tmp", JSON.stringify(s)); fs.renameSync(stateFile + ".tmp", stateFile); };
  const fileOf = (id) => { if (!/^[a-f0-9]{12}$/.test(String(id))) throw new Error("bad id"); return path.join(reportDir, `${id}.md`); };

  function tidy(s, now) {
    for (const r of s.reports) if (r.status === "pending" && now - Date.parse(r.at) > PENDING_MIN * 60e3) { r.status = "failed"; r.error = "no answer from the runner"; }
    const from = now - KEEP_DAYS * 86400e3;
    for (const r of s.reports.filter((x) => Date.parse(x.at) < from)) { try { fs.unlinkSync(fileOf(r.id)); } catch { /* already gone */ } }
    s.reports = s.reports.filter((x) => Date.parse(x.at) >= from);
    return s;
  }

  // The next problem that needs a report, or null. `problems`: problemLog.list() (open ones have end null).
  function due(problems, now = Date.now()) {
    const s = tidy(read(), now);
    const night = nightOf(now);
    if (s.reports.filter((r) => r.night === night).length >= PER_NIGHT) return null;
    const done = new Set(s.reports.map((r) => `${r.key}|${r.start}`));
    return problems
      .filter((p) => !p.end && p.red_now && p.red_since && now - Date.parse(p.red_since) >= RED_MIN * 60e3 && !done.has(`${p.key}|${p.start}`))
      .sort((a, b) => a.red_since.localeCompare(b.red_since))[0] || null;
  }

  // Claim: records the job as pending (it counts toward the night now) and hands the runner what it needs.
  function claim({ problems, timelineEntry, appDirs = [], now = Date.now() }) {
    const p = due(problems, now);
    if (!p) return { job: null };
    const s = tidy(read(), now);
    const id = crypto.randomBytes(6).toString("hex");
    s.reports.push({ id, key: p.key, group: p.group, row: p.row, start: p.start, at: new Date(now).toISOString(), night: nightOf(now), status: "pending", useful: null });
    write(s);
    const entry = timelineEntry ? timelineEntry(p) : null;
    const apps = appDirs.filter((d) => APP_DIR.test(d));
    return { job: { id, problem: { key: p.key, group: p.group, row: p.row, start: p.start, red_since: p.red_since, detail: scrub(p.detail) }, apps,
      timeline: entry ? { cause: entry.cause, before: (entry.before || []).map((e) => ({ at: e.at, kind: e.kind, title: e.title, apps: e.apps || [] })) } : null } };
  }

  // The runner's answer: the report text, or an error. Writes ONLY data\oncall\<id>.md and data\oncall.json.
  function results(body, now = Date.now()) {
    const s = tidy(read(), now);
    const r = s.reports.find((x) => x.id === String(body && body.id || ""));
    if (!r) return { status: 404, error: "No such report." };
    if (r.status !== "pending") return { status: 409, error: "That report is already in." };
    const text = typeof body.report === "string" ? scrub(body.report).trim().slice(0, MAX_REPORT) : "";
    if (text) {
      fs.mkdirSync(reportDir, { recursive: true });
      fs.writeFileSync(fileOf(r.id), text);
      r.status = "done"; r.done_at = new Date(now).toISOString();
    } else {
      r.status = "failed"; r.error = String(body.error || "no report").slice(0, 200);
    }
    write(s);
    return { ok: true, result: r.status };
  }

  function list(now = Date.now()) {
    const s = tidy(read(), now);
    return s.reports.slice().sort((a, b) => b.at.localeCompare(a.at)).map((r) => {
      let text = null;
      if (r.status === "done") { try { text = fs.readFileSync(fileOf(r.id), "utf8"); } catch { text = null; } }
      return { ...r, text };
    });
  }

  function mark(id, useful) {
    const s = read();
    const r = s.reports.find((x) => x.id === String(id));
    if (!r) return { status: 404, error: "No such report." };
    if (![true, false, null].includes(useful)) return { status: 400, error: "useful must be true, false or null." };
    r.useful = useful;
    write(s);
    return { ok: true, useful };
  }

  return { due, claim, results, list, mark, reportDir, stateFile };
}

module.exports = { RED_MIN, PER_NIGHT, nightOf, scrub, makeStore };
