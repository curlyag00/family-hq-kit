/*
 * chiefofstaff.js - the Sunday folder (chief of staff, step 1; grilled with Alex 2026-12-11). Alex only.
 *
 * Every Sunday from 06:00 Central the household assistant's runner (C:\Apps\Assistant\runner\sunday.js) claims a run, starts Claude with
 * the household-assistant tools of House, Vehicles and Trips ONLY, and READ tools only (the service refuses every other tool for that run,
 * see Assistant\src\readonly.js), and posts back up to 5 ranked decisions that are really Alex's, each with its homework (quotes compared,
 * a deadline such as "refundable until the 20th"), plus a short "noticed" list. Nothing is paid, booked, emailed or changed: the run has
 * no tool that could, and this file only stores text.
 *
 *   store:   data/chief-of-staff/sunday.json  { weeks: { "<sunday YYYY-MM-DD>": { state, id, tries, claimed_at, finished_at, error,
 *            decisions, noticed, pushed_at } } }   (the last 8 Sundays are kept)
 *   runner:  POST /_hub/sunday/runner/claim | /results   (the inbox runner's token, data/inbox-runner-token.txt)
 *   Alex:     GET /_hub/sunday (this week's folder and the last few), the page /sunday/, one item on Today all week
 *
 * When: Sunday from 06:00 Central. A failed run (or one that has not answered in 40 minutes) is tried once more, an hour later; after
 * that, or when Sunday passed with no run at all, Today says "No folder this week". One push at 08:00 (or when the folder lands, if later
 * that Sunday), once a week, written down before it is sent so a crash never sends two.
 * Until the very first run, a mid-week Today shows nothing rather than "No folder this week".
 *
 * What the reply may hold is checked here, not trusted: at most 5 decisions (ranked in the order given), each a title, why, the app it came
 * from (house, vehicles, trips), up to 6 homework lines and an optional deadline date; at most 10 noticed lines. Web links, markup and
 * control characters are removed, every field is clipped.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const TZ = "America/Chicago";
const START_HOUR = 6;
const PUSH_HOUR = 8;
const STALE_MS = 40 * 60 * 1000;
const RETRY_MS = 60 * 60 * 1000;
const MAX_TRIES = 2;
const MAX_DECISIONS = 5;
const MAX_HOMEWORK = 6;
const MAX_NOTICED = 10;
const KEEP_WEEKS = 8;
const APPS = ["house", "vehicles", "trips"];

// Local (Central) date, weekday and hour of an instant.
function local(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, weekday: p.weekday, hour: Number(p.hour) };
}
const addDays = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const DOW = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
// The Sunday this folder week started on (today, if today is Sunday).
const weekOf = (ms) => { const l = local(ms); return addDays(l.date, -DOW[l.weekday]); };

const text = (v, n) => String(v ?? "")
  .replace(/\b(?:https?|ftp|file|javascript|data):\/*\S*/gi, " ")   // no links: the folder is Alex's reading, not a place to be sent from
  .replace(/\bwww\.\S+/gi, " ")
  .replace(/[\u0000-\u001f\u007f<>`]/g, " ")
  .replace(/\s+/g, " ").trim().slice(0, n);
const isoDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v)) && new Date(v + "T00:00:00Z").toISOString().slice(0, 10) === v ? String(v) : null);

// The runner's reply -> { decisions, noticed } or { error }. Pure.
function cleanFolder(body) {
  const b = body && typeof body === "object" ? body : {};
  if (!Array.isArray(b.decisions)) return { error: "The reply had no list of decisions." };
  const decisions = [];
  for (const d of b.decisions) {
    if (decisions.length >= MAX_DECISIONS) break;
    if (!d || typeof d !== "object") continue;
    const title = text(d.title, 120);
    if (!title) continue;
    const app = APPS.includes(String(d.app || "").toLowerCase()) ? String(d.app).toLowerCase() : null;
    const homework = (Array.isArray(d.homework) ? d.homework : []).map((h) => text(h, 200)).filter(Boolean).slice(0, MAX_HOMEWORK);
    decisions.push({ rank: decisions.length + 1, title, why: text(d.why, 300), app, homework, deadline: isoDate(d.deadline) });
  }
  const noticed = (Array.isArray(b.noticed) ? b.noticed : []).map((n) => text(n, 200)).filter(Boolean).slice(0, MAX_NOTICED);
  return { decisions, noticed };
}

function createChiefOfStaff(o = {}) {
  const dir = o.dir || process.env.SUNDAY_DIR || path.join(__dirname, "..", "data", "chief-of-staff");
  const file = path.join(dir, "sunday.json");
  const now = o.now || Date.now;

  function read() {
    try { const s = JSON.parse(fs.readFileSync(file, "utf8")); return s && typeof s.weeks === "object" && s.weeks ? s : { weeks: {} }; } catch { return { weeks: {} }; }
  }
  function write(s) {
    const keep = Object.keys(s.weeks).sort().slice(-KEEP_WEEKS);
    s.weeks = Object.fromEntries(keep.map((k) => [k, s.weeks[k]]));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file + ".tmp", JSON.stringify(s, null, 1));
    fs.renameSync(file + ".tmp", file);
  }
  function update(fn) { const s = read(); const r = fn(s); write(s); return r; }

  // A pending run that has not answered in 40 minutes counts as a failed try.
  function settle(w, t) {
    if (w && w.state === "pending" && t - Date.parse(w.claimed_at) > STALE_MS) {
      w.state = "failed"; w.error = "The run did not answer in 40 minutes."; w.finished_at = new Date(t).toISOString(); w.id = null;
    }
    return w;
  }
  const final = (w) => !!w && (w.state === "done" || (w.state === "failed" && w.tries >= MAX_TRIES));

  // -> { job: null } or { job: { id, week, today, apps } }
  function claim() {
    const t = now(), l = local(t);
    if (l.weekday !== "Sun" || l.hour < START_HOUR) return { job: null };
    const week = l.date;
    return update((s) => {
      const w = settle(s.weeks[week], t);
      if (w && (w.state === "pending" || final(w))) return { job: null };
      if (w && w.state === "failed" && t - Date.parse(w.finished_at) < RETRY_MS) return { job: null };
      const id = crypto.randomBytes(6).toString("hex");
      s.weeks[week] = { ...(w || {}), state: "pending", id, tries: ((w && w.tries) || 0) + 1, claimed_at: new Date(t).toISOString(), finished_at: null, error: null };
      return { job: { id, week, today: l.date, apps: APPS.slice() } };
    });
  }

  // body: { id, decisions, noticed } or { id, error }. -> { ok, decisions, noticed } | { status, error }
  function results(body) {
    const b = body && typeof body === "object" ? body : {};
    const t = now();
    return update((s) => {
      const week = Object.keys(s.weeks).find((k) => s.weeks[k] && s.weeks[k].state === "pending" && s.weeks[k].id && s.weeks[k].id === String(b.id || ""));
      if (!week) return { status: 409, error: "No such run (it may have timed out)." };
      const w = s.weeks[week];
      const c = b.error ? { error: text(b.error, 200) || "The run failed." } : cleanFolder(b);
      w.finished_at = new Date(t).toISOString(); w.id = null;
      if (c.error) { w.state = "failed"; w.error = c.error; return { ok: false, failed: true, tries: w.tries, error_saved: c.error }; }
      Object.assign(w, { state: "done", error: null, decisions: c.decisions, noticed: c.noticed });
      return { ok: true, decisions: c.decisions.length, noticed: c.noticed.length };
    });
  }

  // This week's folder as the page and Today see it: { week, state: "waiting"|"running"|"done"|"none", ... }
  function current() {
    const t = now(), l = local(t), week = weekOf(t);
    const s = read(), w = settle(s.weeks[week] ? { ...s.weeks[week] } : null, t);
    const base = { week, today: l.date };
    // Before the very first Sunday run (just deployed mid-week) there is no folder to miss yet.
    if (!w && !Object.keys(s.weeks).length && l.date !== week) return { ...base, state: "first", why: "The first folder comes on Sunday." };
    if (w && w.state === "done") return { ...base, state: "done", decisions: w.decisions || [], noticed: w.noticed || [], finished_at: w.finished_at };
    if (w && final(w)) return { ...base, state: "none", why: w.error || "The run failed." };
    if (l.date === week && (l.hour < START_HOUR || w)) return { ...base, state: l.hour < START_HOUR ? "waiting" : "running", ...(w && w.error ? { last_error: w.error } : {}) };
    if (l.date === week && !w) return { ...base, state: "running" };   // Sunday after 06:00, the runner has not asked yet
    return { ...base, state: "none", why: w && w.error ? w.error : "The Sunday run did not happen (is the AssistantRunner task running?)." };
  }

  function list() {
    const s = read();
    const past = Object.keys(s.weeks).sort().reverse().filter((k) => s.weeks[k].state === "done").slice(0, 4)
      .map((k) => ({ week: k, decisions: s.weeks[k].decisions || [], noticed: s.weeks[k].noticed || [] }));
    return { current: current(), past };
  }

  // One item on Alex's Today, all week. -> [] or [item]
  function todayItems(today) {
    const c = current();
    const base = { app: "sunday", app_name: "Sunday folder", link: "/sunday/", due: today };
    if (c.state === "done") {
      const n = c.decisions.length;
      const soon = c.decisions.filter((d) => d.deadline).sort((a, b) => a.deadline.localeCompare(b.deadline))[0];
      return [{ ...base, id: `sunday-${c.week}`, tone: soon && soon.deadline <= addDays(today, 3) ? "warn" : "",
        title: n ? `Sunday folder: ${n} decision${n === 1 ? "" : "s"} for you` : "Sunday folder: nothing to decide this week",
        detail: n ? `1. ${c.decisions[0].title}${soon ? ` · first deadline ${soon.deadline}` : ""}` : `${c.noticed.length} thing${c.noticed.length === 1 ? "" : "s"} noticed` }];
    }
    if (c.state === "none") return [{ ...base, id: `sunday-${c.week}-none`, tone: "warn", title: "No folder this week", detail: c.why }];
    return [];
  }

  // Sunday from 08:00, once a week, when the folder is done. `send` is notify.send. Written down first, so a crash never pushes twice.
  async function pushTick(send) {
    const t = now(), l = local(t);
    if (l.weekday !== "Sun" || l.hour < PUSH_HOUR) return null;
    const week = l.date;
    const w = read().weeks[week];
    if (!w || w.state !== "done" || w.pushed_at) return null;
    update((s) => { s.weeks[week].pushed_at = new Date(t).toISOString(); });
    const n = (w.decisions || []).length;
    const msg = { to: o.alex || "alex@example.com", title: n ? `Your Sunday folder: ${n} decision${n === 1 ? "" : "s"}` : "Your Sunday folder: nothing to decide",
      body: n ? `First: ${w.decisions[0].title}` : `${(w.noticed || []).length} thing(s) noticed this week.`, link: "/sunday/", tag: `sunday-${week}`, urgency: "normal", app: "hub", source: "sunday" };
    const result = await send(msg);
    return { week, result };
  }

  return { claim, results, current, list, todayItems, pushTick };
}

module.exports = { createChiefOfStaff, cleanFolder, weekOf, local, APPS, MAX_DECISIONS };
