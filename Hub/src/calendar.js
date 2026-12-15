/*
 * calendar.js - Google calendars on the Today page (roadmap C.1, 2026-10-24).
 *
 * Each person picks which family calendars show on THEIR Today page (saved by Access email in data/calendar-prefs.json); the hub
 * reads them with the wall Dashboard's read-only service account (the same key Grammy and Trips use: JWT bearer flow, no library,
 * scope calendar.readonly), so nothing here can write. Which calendars exist comes from calendars.json (a calendar must be shared
 * with the service account to be readable). A calendar's `access` is "family", "adults" (Alex + Sam) or "private" (Alex): a
 * personal calendar added later stays off everyone else's picker AND Today.
 *
 * Events are cached 10 minutes per calendar per day, and a Google outage serves what was cached (up to 6 hours) instead of an
 * empty Today. Recurring events are expanded by Google (`singleEvents`). A multi-day all-day event shows on each day it covers.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { canSee } = require("./access");

const TZ = "America/Chicago";
const SCOPE = "https://www.googleapis.com/auth/calendar.readonly";
const FRESH_MS = 10 * 60 * 1000;
const STALE_MS = 6 * 60 * 60 * 1000;
const DAY = 864e5;

const addDays = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * DAY).toISOString().slice(0, 10);
const localDate = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(ms));
const localTime = (ms) => new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).format(new Date(ms));
const hhmm = (ms) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ms));

function createCalendar(o = {}) {
  // Resolved on every use, so a changed environment (and the tests) takes effect without a reload.
  const cfg = () => ({
    keyFile: o.keyFile || process.env.CALENDAR_KEY_FILE || path.join(__dirname, "..", "..", "Dashboard", "service-account.json"),
    calendarsFile: o.calendarsFile || process.env.CALENDARS_FILE || path.join(__dirname, "..", "calendars.json"),
    prefsFile: o.prefsFile || process.env.CALENDAR_PREFS_FILE || path.join(__dirname, "..", "data", "calendar-prefs.json"),
    api: o.api || process.env.CALENDAR_API || "https://www.googleapis.com/calendar/v3",
  });
  const fetchImpl = o.fetchImpl || ((...a) => fetch(...a));
  const now = o.now || Date.now;

  let token = null, tokenExp = 0;
  const cache = new Map();                                   // "calId|from|to" -> { at, events }

  // ---------- which calendars exist and who may see them
  function all() {
    try { return JSON.parse(fs.readFileSync(cfg().calendarsFile, "utf8").replace(/^﻿/, "")); } catch { return []; }
  }
  const flags = (c) => ({ private: c.access === "private", adults: c.access === "adults" });
  const visible = (viewer) => all().filter((c) => canSee(flags(c), viewer));

  // Off until the service account's key can be found: no key file means "not set up yet", not an error on every Today.
  const configured = () => fs.existsSync(cfg().keyFile);

  // ---------- per-person choices
  function readPrefs() {
    try { return JSON.parse(fs.readFileSync(cfg().prefsFile, "utf8").replace(/^﻿/, "")); } catch { return {}; }
  }
  function selectedIds(viewer) {
    const vis = visible(viewer);
    const mine = viewer.email ? readPrefs()[viewer.email] : null;
    const ids = Array.isArray(mine) ? mine : vis.filter((c) => c.default).map((c) => c.id);
    return vis.filter((c) => ids.includes(c.id)).map((c) => c.id);
  }
  function setSelected(viewer, ids) {
    if (!viewer.email) throw Object.assign(new Error("Sign in first."), { status: 401 });
    if (!Array.isArray(ids)) throw Object.assign(new Error("Pick from the list."), { status: 400 });
    const ok = new Set(visible(viewer).map((c) => c.id));
    if (!ids.every((i) => typeof i === "string" && ok.has(i))) throw Object.assign(new Error("One of those calendars is not available to you."), { status: 400 });
    const prefs = readPrefs();
    prefs[viewer.email] = [...new Set(ids)];
    const { prefsFile } = cfg();
    fs.mkdirSync(path.dirname(prefsFile), { recursive: true });
    const tmp = `${prefsFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(prefs, null, 2));
    fs.renameSync(tmp, prefsFile);                            // never leave half a file for the next reader
  }
  function picker(viewer) {
    const chosen = new Set(selectedIds(viewer));
    return { configured: configured(), can_save: !!viewer.email, calendars: visible(viewer).map((c) => ({ id: c.id, name: c.name, color: c.color, selected: chosen.has(c.id) })) };
  }

  // ---------- Google
  async function accessToken() {
    if (token && now() < tokenExp - 60e3) return token;
    const k = JSON.parse(fs.readFileSync(cfg().keyFile, "utf8"));
    const b64 = (x) => Buffer.from(JSON.stringify(x)).toString("base64url");
    const iat = Math.floor(now() / 1000);
    const uri = k.token_uri || "https://oauth2.googleapis.com/token";
    const unsigned = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iss: k.client_email, scope: SCOPE, aud: uri, iat, exp: iat + 3600 })}`;
    const jwt = `${unsigned}.${crypto.sign("RSA-SHA256", Buffer.from(unsigned), k.private_key).toString("base64url")}`;
    const r = await fetchImpl(uri, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${jwt}`, signal: AbortSignal.timeout(8000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Google sign-in: ${j.error_description || j.error || r.status}`);
    token = j.access_token; tokenExp = now() + (j.expires_in || 3600) * 1000;
    return token;
  }

  async function fetchEvents(calId, from, to) {
    const out = [];
    let pageToken;
    for (let page = 0; page < 4; page++) {
      const qs = new URLSearchParams({
        singleEvents: "true", orderBy: "startTime", maxResults: "250",
        timeMin: new Date(Date.parse(from + "T00:00:00Z") - DAY).toISOString(),        // a day of slack each side: the exact window is
        timeMax: new Date(Date.parse(to + "T00:00:00Z") + 2 * DAY).toISOString(),      // applied below in Chicago time
        ...(pageToken ? { pageToken } : {}),
      });
      const r = await fetchImpl(`${cfg().api}/calendars/${encodeURIComponent(calId)}/events?${qs}`, { headers: { Authorization: `Bearer ${await accessToken()}` }, signal: AbortSignal.timeout(6000) });
      if (r.status === 404 || r.status === 410) return out;
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`Google Calendar: ${(j.error && j.error.message) || r.status}`);
      out.push(...(j.items || []));
      pageToken = j.nextPageToken;
      if (!pageToken) break;
    }
    return out;
  }

  // Cached, with a stale fallback when Google is down.
  async function cached(calId, from, to) {
    const key = `${calId}|${from}|${to}`;
    const hit = cache.get(key);
    if (hit && now() - hit.at < FRESH_MS) return hit.events;
    try {
      const events = await fetchEvents(calId, from, to);
      cache.set(key, { at: now(), events });
      return events;
    } catch (e) {
      if (hit && now() - hit.at < STALE_MS) return hit.events;
      throw e;
    }
  }

  // One calendar event -> one entry per day it falls on inside [from, to].
  function expand(e, cal, from, to) {
    if (e.status === "cancelled" || !e.start) return [];
    const base = { eid: e.id, title: e.summary || "(no title)", link: e.htmlLink || "", location: e.location || "", cal };
    const out = [];
    if (e.start.date) {                                       // all day: the end date is the day AFTER
      const last = addDays(e.end && e.end.date ? e.end.date : addDays(e.start.date, 1), -1);
      const days = Math.round((Date.parse(last) - Date.parse(e.start.date)) / DAY) + 1;
      for (let d = e.start.date, n = 1; d <= last; d = addDays(d, 1), n++) {
        if (d >= from && d <= to) out.push({ ...base, day: d, time: null, at: null, span: days > 1 ? { n, of: days } : null });
      }
    } else if (e.start.dateTime) {
      const ms = Date.parse(e.start.dateTime);
      const d = localDate(ms);
      if (d >= from && d <= to) out.push({ ...base, day: d, time: localTime(ms), at: hhmm(ms), span: null });
    }
    return out;
  }

  // Today-page items for this viewer: from `from` through `to` (ISO dates). Returns { items, errors }.
  async function items(viewer, from, to) {
    const errors = [];
    if (!configured()) return { items: [], errors };
    const vis = visible(viewer);
    const chosen = selectedIds(viewer).map((id) => vis.find((c) => c.id === id));
    const lists = await Promise.all(chosen.map(async (cal) => {
      try { return (await cached(cal.id, from, to)).flatMap((e) => expand(e, cal, from, to)); }
      catch (e) { errors.push({ app: "calendar", name: `${cal.name} calendar`, error: e.name === "TimeoutError" ? "timeout" : e.message }); return []; }
    }));
    // The same event on two chosen calendars (Ski Trip on Family2 and Countdown) is one line, naming both.
    const merged = new Map();
    for (const x of lists.flat()) {
      const k = `${x.title.toLowerCase()}|${x.day}|${x.at || "all"}`;
      const m = merged.get(k);
      if (m) { if (!m.cals.some((c) => c.id === x.cal.id)) m.cals.push(x.cal); } else merged.set(k, { ...x, cals: [x.cal] });
    }
    const out = [...merged.values()].map((x) => ({
      id: `calendar-${x.eid}-${x.day}`, app: "calendar", app_name: x.cals.map((c) => c.name).join(", "),
      title: x.title + (x.span ? ` (day ${x.span.n} of ${x.span.of})` : ""),
      detail: [x.time || "All day", x.location].filter(Boolean).join(" · "),
      due: x.day, tone: "", link: x.link, color: x.cals[0].color, at: x.at || "", external: true,
    }));
    return { items: out, errors };
  }

  return { all, visible, configured, picker, selectedIds, setSelected, items, _cache: cache };
}

module.exports = { createCalendar, calendar: createCalendar() };
