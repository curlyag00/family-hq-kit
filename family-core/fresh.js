// fresh.js - the data-freshness contract (I2-11, 2026-12-02).
//
// Every app with outside or hand-entered data adds `fresh` to its GET /api/status:
//   fresh: [{ source, age_h, max_age_h, at }]
//     source     short plain name ("Weather (Open-Meteo)", "Last water test")
//     age_h      hours since the data was last good, one decimal; null = never
//     max_age_h  the app's own limit, from the data's natural rhythm
//     at         ISO time of the last good data, or null
// The Tech page (scripts\fresh\collect.js, run by health-collect.ps1) shows one "Data freshness" panel:
// green within the limit, amber past it or never. Page only, never a push.
//
//   const fresh = require("../../family-core/fresh");
//   res.json({ ok: true, fresh: fresh.build([{ source: "Weather", at: lastFetch, max_age_h: 6 }]) });
//
// `at` may be a Date, epoch milliseconds, an ISO string, SQLite's "YYYY-MM-DD HH:MM:SS" (UTC, as datetime('now') writes it)
// or a plain "YYYY-MM-DD" (a hand-entered day, counted from noon Chicago time). Anything else counts as never.

const SQLITE_UTC = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function toMs(at) {
  if (at == null || at === "") return null;
  if (at instanceof Date) return Number.isNaN(at.getTime()) ? null : at.getTime();
  if (typeof at === "number") return Number.isFinite(at) && at > 0 ? at : null;
  const s = String(at).trim();
  let ms;
  if (DAY.test(s)) ms = Date.parse(`${s}T12:00:00-06:00`);
  else if (SQLITE_UTC.test(s)) ms = Date.parse(s.replace(" ", "T") + "Z");
  else ms = Date.parse(s);
  return Number.isNaN(ms) ? null : ms;
}

// One entry. `max_age_h` must be a positive number; a bad limit throws (a programming mistake, caught by the app's test).
function entry(source, at, maxAgeH, now = Date.now()) {
  const name = String(source || "").trim().slice(0, 60);
  if (!name) throw new Error("fresh: source name required");
  if (!(typeof maxAgeH === "number" && maxAgeH > 0 && Number.isFinite(maxAgeH))) throw new Error(`fresh: bad max_age_h for ${name}`);
  const ms = toMs(at);
  const nowMs = now instanceof Date ? now.getTime() : now;
  const age = ms == null ? null : Math.max(0, Math.round(((nowMs - ms) / 3600000) * 10) / 10);
  return { source: name, age_h: age, max_age_h: maxAgeH, at: ms == null ? null : new Date(ms).toISOString() };
}

// The whole block from [{ source, at, max_age_h }].
function build(list, now = Date.now()) {
  return (list || []).map((s) => entry(s.source, s.at, s.max_age_h, now));
}

// True when an entry is past its limit or has never had data.
const stale = (e) => e.age_h == null || e.age_h > e.max_age_h;

module.exports = { build, entry, stale, toMs };
