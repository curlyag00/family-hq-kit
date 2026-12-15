/*
 * friction.js - the friction lab, step 1 (2026-12-13): the SHAPE of how Family HQ is used, never its content.
 *
 * shared/usage.js (loaded by nav.js on every hub page, and by Grammy's phone page through the Grammy relay) sends small batches of
 * events: a page / tab and the time on it, a form started and left, a search with no results, a tap on something that is not a
 * button, a load slower than 3 s, a script error. This file checks each event against a fixed list of fields (an event with ANY
 * other field is refused whole, so nothing typed can ride along), stores it with the person and the device class, keeps 90 days.
 *
 * Storage: one JSON-lines file per day in data\friction\ (YYYY-MM-DD.jsonl); the hub has no database, and a day file is pruned by
 * deleting it. Steps 2 and 3 (the weekly report, did-the-fix-help) read these files.
 */
const fs = require("fs");
const path = require("path");

const KEEP_DAYS = 90;
const MAX_EVENTS_PER_POST = 40;
const MAX_POSTS_PER_10MIN = 120;      // per person
const MAX_EVENTS_PER_DAY = 3000;      // per person; the rest of the day is dropped (a page stuck in a loop must not fill the disk)

// Shared pieces of the schema. Strings are short, code-made names only: letters, digits and a few separators. Never free text.
const APP = /^[a-z0-9-]{1,24}$/;
const PAGE = /^[a-z0-9/:#_-]{0,80}$/;
const NAME = /^[A-Za-z0-9_-]{1,40}$/;
const SEL = /^[a-z0-9 >._#-]{1,120}$/;
const SRC = /^[A-Za-z0-9/._-]{0,80}$/;
const int = (lo, hi) => (v) => Number.isInteger(v) && v >= lo && v <= hi;
const re = (r) => (v) => typeof v === "string" && r.test(v);
const msgOk = (v) => typeof v === "string" && v.length <= 2000;   // scrubbed again here before it is stored

// type -> { field: check }. "type", "app" and "page" are on every event.
const TYPES = {
  view: { ms: int(0, 86400000) },          // a page or tab, and how long it was on screen
  form: { form: re(NAME) },                 // a form someone typed in and left without sending
  search0: {},                              // a search that found nothing (the fact only, never the words)
  deadtap: { sel: re(SEL) },                // a tap on something that is not a button or link (the element's path, no text)
  slow: { ms: int(3000, 600000) },          // a page that took longer than 3 s to load
  error: { msg: msgOk, src: re(SRC), line: int(0, 10000000) },   // a script error, message trimmed and scrubbed
};
const COMMON = { type: (v) => Object.prototype.hasOwnProperty.call(TYPES, v), app: re(APP), page: re(PAGE) };

// An error message as the browser gave it -> at most 120 characters with no URL, email, quoted text or long number in it.
function scrubMessage(s) {
  return String(s == null ? "" : s)
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "<url>")
    .replace(/\S+@\S+/g, "<email>")
    .replace(/"[^"]*"|'[^']*'|`[^`]*`/g, '"…"')
    .replace(/\d{4,}/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

// One event from the browser -> the event to store, or null (refused). Unknown fields refuse the whole event.
function clean(e) {
  if (!e || typeof e !== "object" || Array.isArray(e)) return null;
  if (!COMMON.type(e.type)) return null;
  const allowed = { ...COMMON, ...TYPES[e.type] };
  for (const k of Object.keys(e)) if (!allowed[k]) return null;
  for (const [k, ok] of Object.entries(allowed)) {
    if (e[k] === undefined) { if (k === "type" || k === "app") return null; continue; }
    if (!ok(e[k])) return null;
  }
  const out = Object.fromEntries(Object.keys(allowed).filter((k) => e[k] !== undefined).map((k) => [k, e[k]]));
  if (out.msg !== undefined) out.msg = scrubMessage(out.msg);
  return out;
}

// The browser's User-Agent -> phone / tablet / desktop / tv. The User-Agent itself is never stored.
function deviceClass(ua) {
  const u = String(ua || "");
  if (/Tizen|SMART-TV|SmartTV|Web0S|WebOS|CrKey|BRAVIA|AFT[A-Z]|GoogleTV|Android TV|HbbTV/i.test(u)) return "tv";
  if (/iPad|Tablet/i.test(u) || (/Android/i.test(u) && !/Mobile/i.test(u)) || (/Macintosh/i.test(u) && /Mobile\//.test(u))) return "tablet";
  if (/Mobi|iPhone|iPod|Android/i.test(u)) return "phone";
  return "desktop";
}

// A Central-ish calendar day for the file name (the exact zone does not matter for 90-day keeping).
const dayOf = (t) => new Date(t - 6 * 3600 * 1000).toISOString().slice(0, 10);

function createFriction(o = {}) {
  // under node --test (NODE_TEST_CONTEXT) never the real data\ folder
  const dir = o.dir || process.env.FRICTION_DIR || (process.env.NODE_TEST_CONTEXT
    ? path.join(require("os").tmpdir(), `hub-friction-${process.pid}`) : path.join(__dirname, "..", "data", "friction"));
  const now = o.now || Date.now;
  const keepDays = o.keepDays || KEEP_DAYS;
  const posts = new Map();     // person -> [times of recent posts]
  const perDay = new Map();    // "person|day" -> events stored that day (in memory; a restart forgets, which only loosens the cap)

  // who = the person's key (their Access email, or "grammy" through the Grammy relay); device = deviceClass(); body = { e: [...] }
  function accept(who, device, body) {
    const t = now();
    if (!who) return { status: 401, error: "Sign in first." };
    const list = body && Array.isArray(body.e) ? body.e : null;
    if (!list) return { status: 400, error: "Expected { e: [events] }." };
    if (list.length > MAX_EVENTS_PER_POST) return { status: 413, error: "Too many events in one post." };
    const p = String(who).toLowerCase();
    const recent = (posts.get(p) || []).filter((x) => t - x < 600000);
    if (recent.length >= MAX_POSTS_PER_10MIN) { posts.set(p, recent); return { status: 429, error: "Slow down." }; }
    recent.push(t); posts.set(p, recent);
    const d = dayOf(t), key = `${p}|${d}`;
    let used = perDay.get(key) || 0;
    const out = [];
    let refused = 0;
    for (const raw of list) {
      const e = clean(raw);
      if (!e) { refused++; continue; }
      if (used >= MAX_EVENTS_PER_DAY) { refused++; continue; }
      used++;
      out.push(JSON.stringify({ t, p, d: ["phone", "tablet", "desktop", "tv"].includes(device) ? device : "desktop", ...e }));
    }
    perDay.set(key, used);
    if (perDay.size > 500) for (const k of [...perDay.keys()]) if (!k.endsWith(d)) perDay.delete(k);
    if (out.length) {
      try { fs.mkdirSync(dir, { recursive: true }); fs.appendFileSync(path.join(dir, `${d}.jsonl`), out.join("\n") + "\n"); }
      catch { return { status: 500, error: "Could not save." }; }
    }
    return { status: 200, stored: out.length, refused };
  }

  // Delete day files older than keepDays. Returns how many went.
  function prune() {
    const cut = dayOf(now() - keepDays * 86400000);
    let n = 0;
    let files = [];
    try { files = fs.readdirSync(dir); } catch { return 0; }
    for (const f of files) {
      const m = /^(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(f);
      if (m && m[1] < cut) { try { fs.unlinkSync(path.join(dir, f)); n++; } catch { /* next night */ } }
    }
    return n;
  }

  // Every stored event of the last `days` days (optionally one person's), oldest first. Broken lines are skipped.
  function read({ days = keepDays, person } = {}) {
    const from = dayOf(now() - (days - 1) * 86400000);
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f) && f.slice(0, 10) >= from).sort(); } catch { return []; }
    const p = person ? String(person).toLowerCase() : null;
    const out = [];
    for (const f of files) {
      let text = "";
      try { text = fs.readFileSync(path.join(dir, f), "utf8"); } catch { continue; }
      for (const line of text.split("\n")) {
        if (!line) continue;
        try { const e = JSON.parse(line); if (!p || e.p === p) out.push(e); } catch { /* skip */ }
      }
    }
    return out;
  }

  // One person's own summary for "What Family HQ knows about me": totals per kind, per app, per device, and their latest 30 events.
  function mine(person) {
    const list = read({ person });
    const by = (f) => { const m = {}; for (const e of list) m[f(e)] = (m[f(e)] || 0) + 1; return m; };
    const apps = {};
    for (const e of list) {
      const a = (apps[e.app] = apps[e.app] || { app: e.app, views: 0, minutes: 0, forms: 0, search0: 0, deadtaps: 0, slow: 0, errors: 0 });
      if (e.type === "view") { a.views++; a.minutes += (e.ms || 0) / 60000; }
      else if (e.type === "form") a.forms++;
      else if (e.type === "search0") a.search0++;
      else if (e.type === "deadtap") a.deadtaps++;
      else if (e.type === "slow") a.slow++;
      else if (e.type === "error") a.errors++;
    }
    return {
      days: keepDays, total: list.length, since: list.length ? new Date(list[0].t).toISOString() : null,
      kinds: by((e) => e.type), devices: by((e) => e.d),
      apps: Object.values(apps).map((a) => ({ ...a, minutes: Math.round(a.minutes) })).sort((x, y) => y.views - x.views || x.app.localeCompare(y.app)),
      latest: list.slice(-30).reverse().map(({ p, ...rest }) => rest),
    };
  }

  // Alex's Tech card: counts only, per person (named by the caller), last 7 and 90 days. No pages, no selectors, no messages.
  function counts() {
    const list = read({});
    const week = now() - 7 * 86400000;
    const people = {};
    for (const e of list) {
      const x = (people[e.p] = people[e.p] || { person: e.p, week: 0, total: 0, kinds: {}, devices: {} });
      x.total++;
      if (e.t >= week) x.week++;
      x.kinds[e.type] = (x.kinds[e.type] || 0) + 1;
      x.devices[e.d] = (x.devices[e.d] || 0) + 1;
    }
    return { days: keepDays, total: list.length, people: Object.values(people).sort((a, b) => b.total - a.total) };
  }

  return { accept, prune, read, mine, counts, dir };
}

module.exports = { createFriction, clean, scrubMessage, deviceClass, TYPES, KEEP_DAYS, MAX_EVENTS_PER_POST, MAX_EVENTS_PER_DAY };
