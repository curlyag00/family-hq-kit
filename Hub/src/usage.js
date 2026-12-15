/*
 * usage.js - which apps each person actually opens (2026-11-05). Saved by Access email in data/usage.json.
 *
 * The hub proxy calls record() when a signed-in person opens an app's page (a browser navigation, not the app's own API calls). One
 * "visit" = the first open after 30 quiet minutes, so clicking around inside an app counts once. rank() returns the app keys this person
 * opens most over the last 30 days; tiles.js uses it as the DEFAULT order of the top bar and the home tiles when they have not arranged
 * the apps themselves. It only orders what is shown; it never changes who may open what (access.js) and never reads what is inside an app.
 */
const fs = require("fs");
const path = require("path");

const WINDOW_DAYS = 30;       // rank() looks at this many days
const KEEP_DAYS = 45;         // older days are dropped when saving
const GAP_MS = 30 * 60 * 1000;
const MIN_VISITS = 5;         // fewer visits than this in the window and the person has no usage order yet (the default order stays)
const FLUSH_MS = 20 * 1000;

const day = (t) => new Date(t - 6 * 3600 * 1000).toISOString().slice(0, 10);   // a Central-ish day; exact zone does not matter for 30-day totals

function createUsage(o = {}) {
  const file = o.file || process.env.USAGE_FILE || path.join(__dirname, "..", "data", "usage.json");
  const now = o.now || Date.now;
  let data = null;                    // { email: { appKey: { "YYYY-MM-DD": n } } }
  const last = new Map();             // "email|key" -> time of the last counted visit
  let timer = null;

  const load = () => {
    if (data) return data;
    try { const j = JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, "")); data = j && typeof j === "object" ? j : {}; } catch { data = {}; }
    return data;
  };
  const prune = () => {
    const cut = day(now() - KEEP_DAYS * 86400000);
    for (const [e, apps] of Object.entries(data)) {
      for (const [k, days] of Object.entries(apps)) {
        for (const d of Object.keys(days)) if (d < cut) delete days[d];
        if (!Object.keys(days).length) delete apps[k];
      }
      if (!Object.keys(apps).length) delete data[e];
    }
  };
  const flush = () => {
    timer = null;
    if (!data) return;
    try {
      prune();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data));
      fs.renameSync(tmp, file);          // never leave half a file for the next reader
    } catch { /* usage is a nicety: a failed save must never break an app page */ }
  };

  // email = Access email (nothing is recorded without one); key = the app's hub key. Returns true when it counted a visit.
  function record(email, key) {
    if (!email || typeof key !== "string") return false;
    const e = String(email).trim().toLowerCase(), t = now(), id = `${e}|${key}`;
    if (t - (last.get(id) || 0) < GAP_MS) return false;
    last.set(id, t);
    const d = load();
    const days = ((d[e] = d[e] || {})[key] = d[e][key] || {});
    const today = day(t);
    days[today] = (days[today] || 0) + 1;
    if (!timer) { timer = setTimeout(flush, FLUSH_MS); if (timer.unref) timer.unref(); }
    return true;
  }

  // -> app keys, most opened first (ties by earlier-listed key staying put is the caller's job), only those in `known`;
  // [] until the person has MIN_VISITS visits in the window.
  function rank(email, known) {
    if (!email) return [];
    const mine = load()[String(email).trim().toLowerCase()];
    if (!mine) return [];
    const from = day(now() - (WINDOW_DAYS - 1) * 86400000);
    const counts = [];
    let total = 0;
    for (const [k, days] of Object.entries(mine)) {
      if (!known.has(k)) continue;
      const n = Object.entries(days).reduce((s, [d, c]) => s + (d >= from ? c : 0), 0);
      if (n > 0) { counts.push([k, n]); total += n; }
    }
    if (total < MIN_VISITS) return [];
    return counts.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([k]) => k);
  }
  return { record, rank, flush };
}

module.exports = { createUsage, usage: createUsage(), MIN_VISITS, GAP_MS };
