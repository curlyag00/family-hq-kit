/*
 * notify.js - the household notification policy in front of push.js (roadmap s5a, 2026-10-31).
 *
 * Every push goes through send() here. For each recipient it decides, from the call's `urgency` and that person's own settings:
 *   urgent                     -> sent now, always (quiet hours and per-app settings never stop it)
 *   app set to "off"           -> dropped
 *   app set to "summary"       -> held for the daily summary (SUMMARY_AT, Central)
 *   normal / low in quiet time -> held; delivered once when quiet time ends (normal ones one by one, up to MAX_SINGLES,
 *                                 low ones and any overflow folded into ONE summary push)
 *   otherwise                  -> sent now
 * A held push with a `tag` replaces an earlier held one with the same tag; a `clear` for that tag removes it.
 * Result of send(): { status, sent, failed, removed, held, muted, skipped? }. Callers treat sent > 0 OR held > 0 OR muted > 0 as handled,
 * so they do NOT fall back to the old Home Assistant push for something the hub deliberately kept quiet.
 *
 * Settings are per person (by Access email) in data/push-prefs.json: { quiet: {on, start, end}, apps: {key: "on"|"off"|"summary"} }.
 * Default quiet time is 23:00-05:00 Central (Alex, 2026-10-31). Held pushes live in data/push-held.json (48 h at most, 100 per person).
 */
const fs = require("fs");
const path = require("path");

const TZ = "America/Chicago";
const DEFAULT_QUIET = { on: true, start: "23:00", end: "05:00" };
const SUMMARY_AT = "08:00";
const MAX_SINGLES = 3;
const MAX_HELD = 100;
const HOLD_MS = 48 * 3600e3;
const RETRY_MS = 6 * 3600e3;   // an urgent push with retry: true is tried again for up to 6 hours
const URGENCY = ["urgent", "normal", "low"];
const MODES = ["on", "off", "summary"];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const KEY = /^[a-z0-9]{2,30}$/;
const KIND = /^[a-z0-9-]{2,30}$/;

const mins = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
const cleanUrgency = (u) => (URGENCY.includes(u) ? u : "normal");

// route(kind, to) -> { to: [emails], app } | null (alertroutes.js, 2026-12-02): an alert KIND goes to the people Alex ticked for it.
function createNotify({ pushes, dataDir, now = Date.now, setInterval: si = setInterval, onEvent = () => {}, route = null } = {}) {
  const prefsFile = path.join(dataDir, "push-prefs.json");
  const heldFile = path.join(dataDir, "push-held.json");
  const readJson = (f, d) => { try { const j = JSON.parse(fs.readFileSync(f, "utf8").replace(/^﻿/, "")); return j && typeof j === "object" ? j : d; } catch { return d; } };
  const writeJson = (f, o) => { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(f + ".tmp", JSON.stringify(o, null, 2)); fs.renameSync(f + ".tmp", f); };

  const central = (t = now()) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
  };

  // ---- settings
  const prefsOf = (email) => (readJson(prefsFile, {})[email] || {});
  function settings(email) {
    const m = prefsOf(email);
    const q = m.quiet && HHMM.test(m.quiet.start) && HHMM.test(m.quiet.end) ? { on: m.quiet.on !== false, start: m.quiet.start, end: m.quiet.end } : { ...DEFAULT_QUIET };
    const apps = {};
    for (const [k, v] of Object.entries(m.apps || {})) if (KEY.test(k) && MODES.includes(v) && v !== "on") apps[k] = v;
    const kinds = {};   // this person's own mute of an alert kind Alex sends them (never an un-mute: only Alex picks who gets a kind)
    for (const [k, v] of Object.entries(m.kinds || {})) if (KIND.test(k) && MODES.includes(v) && v !== "on") kinds[k] = v;
    return { quiet: q, apps, kinds, summary_at: SUMMARY_AT, digest: m.digest === true };
  }
  // HB-7: the overnight digest is OPT-IN per person (default off) and a file Hub\data\digest-off switches it off for everyone.
  const digestPaused = () => fs.existsSync(path.join(dataDir, "digest-off"));
  const digestOn = (email) => settings(email).digest && !digestPaused();
  // known = app keys this person may see. Only those can be set; "on" (the default) is not stored.
  // knownKinds = the alert kinds this person currently gets (alertroutes.kindsFor); only those can be muted.
  function setSettings(email, body, known, knownKinds = new Set()) {
    if (!email) return { status: 400, error: "Sign in to change notifications." };
    const b = body && typeof body === "object" ? body : {};
    const cur = settings(email);
    let quiet = cur.quiet;
    if (b.quiet && typeof b.quiet === "object") {
      const { on, start, end } = b.quiet;
      if (start !== undefined && !HHMM.test(start)) return { status: 400, error: "Start time must look like 23:00." };
      if (end !== undefined && !HHMM.test(end)) return { status: 400, error: "End time must look like 05:00." };
      quiet = { on: on === undefined ? quiet.on : on === true, start: start || quiet.start, end: end || quiet.end };
    }
    let apps = cur.apps;
    if (b.apps && typeof b.apps === "object") {
      apps = { ...apps };
      for (const [k, v] of Object.entries(b.apps)) {
        if (!known.has(k) || !MODES.includes(v)) continue;
        if (v === "on") delete apps[k]; else apps[k] = v;
      }
    }
    let kinds = cur.kinds;
    if (b.kinds && typeof b.kinds === "object") {
      kinds = { ...kinds };
      for (const [k, v] of Object.entries(b.kinds)) {
        if (!knownKinds.has(k) || !MODES.includes(v)) continue;
        if (v === "on") delete kinds[k]; else kinds[k] = v;
      }
    }
    const digest = b.digest === undefined ? cur.digest : b.digest === true;
    const all = readJson(prefsFile, {});
    all[email] = { quiet, apps, kinds, digest };
    writeJson(prefsFile, all);
    return { ok: true, ...settings(email) };
  }

  const inQuiet = (email, t = now()) => {
    const q = settings(email).quiet;
    if (!q.on || q.start === q.end) return false;
    const m = central(t).min, a = mins(q.start), z = mins(q.end);
    return a < z ? m >= a && m < z : m >= a || m < z;   // the window may cross midnight
  };

  // ---- the held queue: { held: [{email,title,body,link,tag,urgency,app,source,at,kind}], summarySent: {email: "YYYY-MM-DD"} }
  const readState = () => { const s = readJson(heldFile, {}); return { held: Array.isArray(s.held) ? s.held : [], summarySent: s.summarySent || {}, digestSent: s.digestSent || {} }; };
  function hold(item) {
    const s = readState();
    if (item.tag) s.held = s.held.filter((h) => !(h.email === item.email && h.tag === item.tag));
    s.held.push(item);
    const mine = s.held.filter((h) => h.email === item.email);
    if (mine.length > MAX_HELD) { const drop = new Set(mine.slice(0, mine.length - MAX_HELD)); s.held = s.held.filter((h) => !drop.has(h)); }
    writeJson(heldFile, s);
  }
  const heldCount = () => readState().held.length;

  async function send(o) {
    o = o || {};
    const urgency = cleanUrgency(o.urgency);
    let app = typeof o.app === "string" && KEY.test(o.app) ? o.app : "";
    let emails = [].concat(o.to || []).map((e) => String(e).trim().toLowerCase()).filter(Boolean);
    // An alert kind (2026-12-02): the hub decides who gets it (Alex's grid); with no saved choice it goes to the caller's own `to` (or Alex).
    const kind = route && typeof o.kind === "string" ? o.kind : "";
    const routed = kind ? route(kind, emails) : null;
    if (routed) { emails = routed.to; if (!app && routed.app) app = routed.app; o = { ...o, app: app || o.app }; }
    if (!emails.length || !o.title) return pushes.send({ ...o, to: emails });
    const nowNow = [], res = { held: 0, muted: 0 };
    // A newer push with the same tag (e.g. "recovered" after "down") means an older one still waiting for a retry is out of date.
    if (o.tag) {
      const s = readState(); const keep = s.held.filter((h) => !(h.kind === "retry" && h.tag === o.tag && emails.includes(h.email)));
      if (keep.length !== s.held.length) { s.held = keep; writeJson(heldFile, s); }
    }
    for (const email of emails) {
      if (o.clear === true && o.tag) {   // taking a notification away also removes a held copy of it
        const s = readState(); const keep = s.held.filter((h) => !(h.email === email && h.tag === o.tag));
        if (keep.length !== s.held.length) { s.held = keep; writeJson(heldFile, s); }
        nowNow.push(email); continue;
      }
      const st = urgency === "urgent" ? null : settings(email);
      const mode = !st ? "on" : (routed && st.kinds[kind]) || (app && st.apps[app]) || "on";
      if (!(o.clear === true) && o.quiet !== true) { try { onEvent({ email, app, title: String(o.title), body: String(o.body || ""), link: o.link || "", tag: o.tag || "" }); } catch { /* the feed never blocks a push */ } }
      const item = { email, title: String(o.title), body: String(o.body || ""), link: o.link || "", tag: o.tag || "", urgency, app, source: o.source || "local", at: now(), kind: "quiet" };
      if (urgency === "urgent") nowNow.push(email);
      else if (mode === "off") res.muted++;
      else if (mode === "summary") { hold({ ...item, kind: "summary" }); res.held++; }
      else if (inQuiet(email)) { hold(item); res.held++; }
      else nowNow.push(email);
    }
    // Retry (Later #1, 2026-11-12): an URGENT push sent with retry: true that fails for a passing reason (Google or the internet: a 502,
    // or every phone failing) is kept as kind "retry" and tried again by the minute timer for up to RETRY_MS. The answer still says it
    // failed, so a caller that does NOT opt in falls back to Home Assistant as before; a caller that opts in must not also fall back.
    if (o.retry === true && urgency === "urgent" && o.clear !== true && nowNow.length) {
      const agg = { status: 200, sent: 0, failed: 0, removed: 0 };
      let retrying = 0;
      for (const email of nowNow) {   // one at a time, so we know whose phone it did not reach
        const r = await pushes.send({ ...o, to: [email] });
        if (r.status !== 200) agg.status = r.status, agg.error = r.error;
        agg.sent += r.sent || 0; agg.failed += r.failed || 0; agg.removed += r.removed || 0;
        if (passing(r)) {
          hold({ email, title: String(o.title), body: String(o.body || ""), link: o.link || "", tag: o.tag || "", urgency, app, source: o.source || "local",
            at: now(), kind: "retry", tries: 1, next: now() + retryGap(1), quiet: o.quiet === true });
          retrying++;
        }
      }
      if (agg.sent > 0 && agg.status !== 200) agg.status = 200;
      return { ...agg, ...res, retrying };
    }
    const r = nowNow.length ? await pushes.send({ ...o, to: nowNow }) : { status: 200, sent: 0, failed: 0, removed: 0 };
    return { ...r, ...res };
  }
  // A failure worth trying again: Google / the network (5xx, or phones there but none reached), or the hourly cap. Not: no phone, no key, bad request.
  const passing = (r) => !!r && (r.status >= 500 || r.status === 429 || (r.status === 200 && !(r.sent > 0) && r.failed > 0));
  // 1, 2, 4, 8 minutes, then every 10 minutes
  const retryGap = (tries) => Math.min(10, 2 ** Math.max(0, tries - 1)) * 60e3;
  async function retryDue(s, t) {
    const keep = [];
    for (const h of s.held) {
      if (h.kind !== "retry") { keep.push(h); continue; }
      if (t - h.at >= RETRY_MS) continue;               // gave up after 6 hours
      if ((h.next || 0) > t) { keep.push(h); continue; }
      const r = await pushes.send({ to: [h.email], title: h.title, body: h.body, link: h.link, tag: h.tag, quiet: h.quiet === true, source: h.source, app: h.app, urgency: h.urgency });
      if (passing(r)) keep.push({ ...h, tries: (h.tries || 1) + 1, next: t + retryGap((h.tries || 1) + 1) });
      // delivered, or a lasting reason (no phone, no key): done
    }
    s.held = keep;
  }

  // Deliver what is due. A person's quiet items go out when their quiet time is over; summary items once a day at SUMMARY_AT.
  async function flush() {
    const s = readState(), t = now(), c = central(t);
    s.held = s.held.filter((h) => t - h.at < HOLD_MS);
    await retryDue(s, t);
    const keep = s.held.filter((h) => h.kind === "retry");   // retries are handled above, never folded into quiet / summary delivery
    const byPerson = {};
    for (const h of s.held) if (h.kind !== "retry") (byPerson[h.email] = byPerson[h.email] || []).push(h);
    for (const [email, items] of Object.entries(byPerson)) {
      const quietDue = !inQuiet(email, t);
      const summaryDue = c.min >= mins(SUMMARY_AT) && s.summarySent[email] !== c.date;
      const out = [], stay = [];
      for (const h of items) ((h.kind === "summary" ? summaryDue : quietDue) ? out : stay).push(h);
      if (summaryDue && out.some((h) => h.kind === "summary")) s.summarySent[email] = c.date;
      keep.push(...stay);
      // HB-7: for someone who chose the digest, everything held in quiet time goes out as ONE push (2+ items; once a day; never urgent ones, they
      // were never held). A failed send keeps the items held. Summary-mode items are untouched (their own daily summary).
      let batch = out;
      if (digestOn(email) && s.digestSent[email] !== c.date) {
        const dq = out.filter((h) => h.kind === "quiet");
        if (dq.length >= 2) {
          batch = out.filter((h) => !dq.includes(h));
          const first = dq.slice(0, 3).map((h) => h.title).join("; ") + (dq.length > 3 ? `; and ${dq.length - 3} more` : "");
          const r = await pushes.send({ to: email, title: `${dq.length} things came in overnight`, body: first, link: "https://apps.family.example/", tag: "overnight-digest", source: "notify" });
          if (r.status === 200 && r.sent > 0) s.digestSent[email] = c.date; else keep.push(...dq);
        }
      }
      if (!batch.length) continue;
      const singles = batch.filter((h) => h.kind === "quiet" && h.urgency === "normal").slice(0, MAX_SINGLES);
      const rest = batch.filter((h) => !singles.includes(h));
      let ok = true;
      for (const h of singles) {
        const r = await pushes.send({ to: email, title: h.title, body: h.body, link: h.link, tag: h.tag, source: h.source, app: h.app, urgency: h.urgency });
        if (!(r.status === 200 && r.sent > 0) && r.status !== 400) ok = false;
        if (!ok) { keep.push(h); }
      }
      if (rest.length) {
        const title = rest.every((h) => h.kind === "summary") ? `Daily summary: ${rest.length} update${rest.length === 1 ? "" : "s"}` : `${rest.length} update${rest.length === 1 ? "" : "s"} while you were away`;
        const body = rest.map((h) => h.title).slice(0, 8).join("; ") + (rest.length > 8 ? `; and ${rest.length - 8} more` : "");
        const r = await pushes.send({ to: email, title, body, link: "https://apps.family.example/", tag: "summary", source: "notify" });
        if (!(r.status === 200 && r.sent > 0)) keep.push(...rest);
      }
    }
    s.held = keep;
    writeJson(heldFile, s);
    return { held: keep.length };
  }
  let timer = null;
  function start() { if (!timer) { timer = si(() => { flush().catch(() => {}); }, 60e3); if (timer.unref) timer.unref(); } return timer; }

  return { send, flush, start, settings, setSettings, inQuiet, heldCount, digestPaused, DEFAULT_QUIET };
}

module.exports = { createNotify, DEFAULT_QUIET, SUMMARY_AT, MAX_SINGLES, cleanUrgency };
