/*
 * problemlog.js - "Is it me?" step 1 (2026-12-12): a lasting log of Tech page problems. health-state.json only knows the problems open
 * right now, so nothing remembered yesterday's red row once it cleared.
 *
 * scripts\health-collect.ps1 (task HealthCheck, every 5 min) writes health.json and then runs this file:
 *   node Hub\src\problemlog.js <health.json> [<problem-log.json>]     (default: problem-log.json next to health.json)
 * Each run: a red ('bad') or amber ('warn') row opens a problem {row, group, start, colour, detail, red_now, red_since}; the first run where the row is ok
 * or gone closes it (end). Colour is the worst seen while open (amber that turns red stays red). A row that comes back within
 * REOPEN_MIN of closing reopens the same problem (a flapping row is one problem, not ten). After a gap in the runs (box off, task
 * stopped) a problem that is found fixed is closed at the last run that still saw it, marked end_guess.
 * The collector also hands over the last boot time and recent Windows Update installs (`machine_events`); they are kept here for
 * the Timeline (Windows has no other record the hub can read). Closed problems are kept KEEP_DAYS days.
 * Pure: rowsOf(health), update(log, health, nowMs). The CLI writes atomically (tmp + rename) and never throws past its exit code.
 */
const fs = require("fs");
const path = require("path");

const REOPEN_MIN = 10;
const GAP_MIN = 30;
const KEEP_DAYS = 180;
const MAX_CLOSED = 3000;
const COLOUR = { bad: "red", warn: "amber" };

const empty = () => ({ version: 1, last_run: null, open: {}, closed: [], machine: { boots: [], updates: [] } });
const arr = (x) => (Array.isArray(x) ? x : x == null ? [] : [x]);   // PowerShell turns a one-item array into an object
const clip = (s, n) => String(s == null ? "" : s).slice(0, n);

function rowsOf(health) {
  const out = [];
  for (const g of arr(health && health.groups)) {
    for (const it of arr(g && g.items)) {
      const colour = it && COLOUR[it.status];
      if (!colour) continue;
      out.push({ key: `${clip(g.name, 60)} / ${clip(it.name, 120)}`, group: clip(g.name, 60), row: clip(it.name, 120), colour, detail: clip(it.detail, 300) });
    }
  }
  return out;
}

function normal(log) {
  const l = log && typeof log === "object" ? log : {};
  return { version: 1, last_run: l.last_run || null, open: l.open && typeof l.open === "object" ? l.open : {}, closed: arr(l.closed),
    machine: { boots: arr(l.machine && l.machine.boots), updates: arr(l.machine && l.machine.updates) } };
}

function update(logIn, health, nowMs = Date.now()) {
  const log = normal(JSON.parse(JSON.stringify(logIn || empty())));
  const now = new Date(nowMs).toISOString();
  const gap = log.last_run && nowMs - Date.parse(log.last_run) > GAP_MIN * 60e3;
  const seen = new Map(rowsOf(health).map((r) => [r.key, r]));
  // still open, or fixed now
  for (const [key, p] of Object.entries(log.open)) {
    const r = seen.get(key);
    if (r) {
      if (r.colour === "red") { p.colour = "red"; if (!p.red_now) p.red_since = now; }
      p.red_now = r.colour === "red";
      p.detail = r.detail; p.last_seen = now;
      continue;
    }
    const end = gap ? p.last_seen || log.last_run : now;
    log.closed.push({ ...p, end, ...(gap ? { end_guess: true } : {}) });
    delete log.open[key];
  }
  // new (or back within REOPEN_MIN of closing)
  for (const [key, r] of seen) {
    if (log.open[key]) continue;
    let i = -1;
    for (let k = log.closed.length - 1; k >= 0; k--) if (log.closed[k].key === key) { i = k; break; }
    const back = i >= 0 && nowMs - Date.parse(log.closed[i].end) <= REOPEN_MIN * 60e3;
    if (back) {
      const { end, end_guess, ...p } = log.closed.splice(i, 1)[0];
      log.open[key] = { ...p, colour: r.colour === "red" ? "red" : p.colour, detail: r.detail, last_seen: now, red_now: r.colour === "red", red_since: r.colour === "red" ? (p.red_now ? p.red_since : now) : p.red_since };
    } else {
      log.open[key] = { key, group: r.group, row: r.row, start: now, colour: r.colour, detail: r.detail, last_seen: now, red_now: r.colour === "red", ...(r.colour === "red" ? { red_since: now } : {}) };
    }
  }
  // machine events from the collector
  const me = (health && health.machine_events) || {};
  if (me.boot && Number.isFinite(Date.parse(me.boot))) {
    const b = new Date(Date.parse(me.boot)).toISOString();
    if (!log.machine.boots.some((x) => Math.abs(Date.parse(x) - Date.parse(b)) < 120e3)) log.machine.boots.push(b);
  }
  for (const u of arr(me.updates)) {
    if (!u || !Number.isFinite(Date.parse(u.at))) continue;
    const e = { at: new Date(Date.parse(u.at)).toISOString(), title: clip(u.title, 200) };
    if (!log.machine.updates.some((x) => x.at === e.at && x.title === e.title)) log.machine.updates.push(e);
  }
  // prune
  const keepFrom = nowMs - KEEP_DAYS * 86400e3, machineFrom = nowMs - 60 * 86400e3;
  log.closed = log.closed.filter((p) => Date.parse(p.end) >= keepFrom).sort((a, b) => a.start.localeCompare(b.start)).slice(-MAX_CLOSED);
  log.machine.boots = log.machine.boots.filter((b) => Date.parse(b) >= machineFrom).sort();
  log.machine.updates = log.machine.updates.filter((u) => Date.parse(u.at) >= machineFrom).sort((a, b) => a.at.localeCompare(b.at));
  log.last_run = now;
  return log;
}

// Every problem, open and closed, newest start first (what the Timeline reads).
function list(log) {
  const l = normal(log);
  return [...Object.values(l.open).map((p) => ({ ...p, end: null })), ...l.closed].sort((a, b) => b.start.localeCompare(a.start));
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, ""));
function read(file) { try { return normal(readJson(file)); } catch { return empty(); } }

function run(healthFile, logFile = path.join(path.dirname(healthFile), "problem-log.json"), nowMs = Date.now()) {
  const health = readJson(healthFile);
  const next = update(read(logFile), health, nowMs);
  const tmp = `${logFile}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next));
  fs.renameSync(tmp, logFile);
  return next;
}

if (require.main === module) {
  try { run(process.argv[2], process.argv[3]); process.exit(0); }
  catch (e) { process.stderr.write(`problemlog: ${e.message}\n`); process.exit(1); }
}

module.exports = { REOPEN_MIN, GAP_MIN, KEEP_DAYS, empty, rowsOf, update, list, read, run };
