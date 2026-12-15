/*
 * events.js - the household event feed (roadmap s5b, 2026-10-31). Apps report what happened ONCE; the hub keeps a log per person
 * and Today's "What's new", the Morning brief and the household assistant read this one stream.
 *
 *   POST /_hub/events  (loopback + X-Push-Token, no Cf-Ray: the same door rules as /_hub/push/send)
 *     { app: "chores", what: "Zoe finished the dishes", who?: "Zoe", link?: "/chores/",
 *       to?: [emails] | audience?: "family" | "adults" | "private", at?: ISO time, key?: "dedupe key" }
 *
 * Stored per person (data/events.json), 30 days, at most MAX_PER_PERSON each. The same app + text + key for one person within an hour is kept once.
 * CHEERS (kids loop, 2026-12-02): `cheer: true` + `key` makes a "well done" toast for a KID (any other recipient is dropped, so nothing reaches
 * a parent). It is kept out of the feed and the unread count; `cheers(email)` hands the unseen ones to the kid's page (shared/ui.js
 * familyUI.cheers) and `cheerSeen` marks them, so each shows once on one device. One key per person per day, whichever app reports it.
 * HOUSE (house critter, 2026-12-13): `audience: "house"` stores the event for NOBODY (no feed line, no unread count); it is only handed to
 * the listeners given as `onAdd` (src/critter.js), so an app can tell the critter "a run" without putting a line on everyone's Today.
 * Every stored event is handed to `onAdd` too, once (not once per recipient): { id, at, app, key?, what, cheer?, house? }.
 * Every push the hub sends is also recorded here for its recipient (even one a person muted or that quiet hours held), so a muted
 * app's news is still readable on Today. Reading is filtered again by canSee, so an event can never outlive a person's access to its app.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const KEEP_DAYS = 30;
const MAX_PER_PERSON = 200;
const MAX_PER_HOUR = 600;
const KEY = /^[a-z0-9]{2,30}$/;
const clean = (v, n) => String(v ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);

function createEvents({ dataDir, now = Date.now, people = () => [], onAdd = null } = {}) {
  const file = path.join(dataDir, "events.json");
  let recent = [];
  const read = () => { try { const j = JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, "")); return j && typeof j === "object" ? j : {}; } catch { return {}; } };
  const write = (o) => { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(file + ".tmp", JSON.stringify(o)); fs.renameSync(file + ".tmp", file); };
  const hubLink = (l) => (/^\/[a-z0-9_\-/.]*$/i.test(String(l || "")) ? String(l) : "");

  // people() -> [{ email, private, adult }]. audience: family = everyone, adults = Alex + Sam, private = Alex.
  function recipients(b) {
    const all = people();
    const known = new Map(all.map((p) => [String(p.email).toLowerCase(), p]));
    if (Array.isArray(b.to) && b.to.length) return [...new Set(b.to.map((e) => String(e).trim().toLowerCase()))].filter((e) => known.has(e));
    const a = b.audience;
    return all.filter((p) => a === "private" ? p.private : a === "adults" ? (p.private || p.adult) : a === "family").map((p) => String(p.email).toLowerCase());
  }

  // -> { status, ok, stored } | { status, error }
  function add(b, { source } = {}) {
    b = b && typeof b === "object" ? b : {};
    const app = String(b.app || "");
    const what = clean(b.what, 200);
    if (!KEY.test(app) || !what) return { status: 400, error: "Need app and what." };
    const t = now();
    while (recent.length && t - recent[0] > 3600e3) recent.shift();
    if (recent.length >= MAX_PER_HOUR) return { status: 429, error: "Too many events this hour." };
    const isCheer = b.cheer === true;
    const ck = clean(b.key, 60);
    if (isCheer && !ck) return { status: 400, error: "A cheer needs a key." };
    const tell = (ev) => { if (onAdd) try { onAdd(ev); } catch { /* a listener never breaks the feed */ } };
    if (b.audience === "house" && !isCheer && !(Array.isArray(b.to) && b.to.length)) {
      let hat = Date.parse(b.at); if (!(hat > t - KEEP_DAYS * 864e5) || hat > t + 6e4) hat = t;
      recent.push(t);
      tell({ id: crypto.randomBytes(6).toString("hex"), at: new Date(hat).toISOString(), app, what, key: ck || undefined, house: true });
      return { status: 200, ok: true, stored: 0 };
    }
    let to = recipients(b);
    if (isCheer) { const kids = new Set(people().filter((p) => p.kid).map((p) => String(p.email).toLowerCase())); to = to.filter((e) => kids.has(e)); }
    if (!to.length) return isCheer ? { status: 200, ok: true, stored: 0 } : { status: 400, error: "Nobody to tell (give `to` or `audience`)." };
    let at = Date.parse(b.at); if (!(at > t - KEEP_DAYS * 864e5) || at > t + 6e4) at = t;
    const ev = { id: crypto.randomBytes(6).toString("hex"), at: new Date(at).toISOString(), app, what, who: clean(b.who, 40) || undefined, link: hubLink(b.link) || undefined, src: source || undefined };
    const dk = `${app}|${what}|${clean(b.key, 60)}`;
    const all = read(); let stored = 0;
    for (const e of to) {
      const list = (all[e] = all[e] || []);
      if (isCheer && list.some((x) => x.cheer && x.key === ck && Math.abs(at - Date.parse(x.at)) < 864e5)) continue;
      if (!isCheer && list.some((x) => `${x.app}|${x.what}|${x.key || ""}` === dk && at - Date.parse(x.at) < 3600e3 && at >= Date.parse(x.at))) continue;
      list.unshift({ ...ev, key: ck || undefined, ...(isCheer ? { cheer: true } : {}) });
      const cutoff = t - KEEP_DAYS * 864e5;
      all[e] = list.filter((x) => Date.parse(x.at) >= cutoff).sort((x, y) => y.at.localeCompare(x.at)).slice(0, MAX_PER_PERSON);
      stored++;
    }
    if (stored) { write(all); recent.push(t); tell({ id: ev.id, at: ev.at, app, what, key: ck || undefined, ...(isCheer ? { cheer: true } : {}) }); }
    return { status: 200, ok: true, stored };
  }

  // Newest first, for one person. canSee(appKey) lets the caller drop apps the person may not open. -> [{ id, at, app, what, who?, link? }]
  function list(email, { days = 7, limit = 40, canSee = () => true, hideDismissed = false } = {}) {
    const cutoff = now() - Math.min(Math.max(Number(days) || 7, 1), KEEP_DAYS) * 864e5;
    return (read()[String(email || "").toLowerCase()] || [])
      .filter((x) => !x.cheer && Date.parse(x.at) >= cutoff && canSee(x.app) && !(hideDismissed && x.dismissed))
      .slice(0, Math.min(Math.max(Number(limit) || 40, 1), 100))
      .map(({ key, src, dismissed, ...x }) => x);
  }

  // Cheers not shown yet, oldest first, from the last 12 hours (an old one is no longer "just now"). -> [{ id, at, app, what, link? }]
  function cheers(email) {
    const cutoff = now() - 12 * 3600e3;
    return (read()[String(email || "").toLowerCase()] || []).filter((x) => x.cheer && !x.seen && Date.parse(x.at) >= cutoff)
      .reverse().slice(0, 5).map(({ id, at, app, what, link }) => ({ id, at, app, what, link }));
  }
  // Marks them shown; answers the ids that were NOT seen before, so two tabs asking at once show each cheer only once.
  function cheerSeen(email, ids) {
    const e = String(email || "").toLowerCase();
    const want = new Set((Array.isArray(ids) ? ids : []).map(String).slice(0, 20));
    const all = read(); const mine = all[e] || []; const fresh = [];
    for (const x of mine) if (x.cheer && !x.seen && want.has(x.id)) { x.seen = true; fresh.push(x.id); }
    if (fresh.length) { all[e] = mine; write(all); }
    return { ok: true, ids: fresh };
  }

  // Hides events from ONE person's Around the house block (a flag only; the assistant's whats_new still sees them). ids: array of event ids, or "all".
  function dismiss(email, ids) {
    const e = String(email || "").toLowerCase();
    const all = read(); const mine = all[e] || [];
    const want = ids === "all" ? null : new Set((Array.isArray(ids) ? ids : []).map(String));
    let n = 0;
    for (const x of mine) if (!x.dismissed && (!want || want.has(x.id))) { x.dismissed = true; n++; }
    if (n) { all[e] = mine; write(all); }
    return { ok: true, dismissed: n };
  }
  // HB2-8: a read pointer per person (data\events-read.json). Unread = events newer than it; a person with no pointer yet counts the last 2 days.
  const readFile = path.join(dataDir, "events-read.json");
  const readPtr = () => { try { const j = JSON.parse(fs.readFileSync(readFile, "utf8").replace(/^﻿/, "")); return j && typeof j === "object" ? j : {}; } catch { return {}; } };
  function unread(email, { canSee = () => true } = {}) {
    const e = String(email || "").toLowerCase();
    const since = Date.parse(readPtr()[e]) || now() - 2 * 864e5;
    return (read()[e] || []).filter((x) => !x.cheer && Date.parse(x.at) > since && canSee(x.app)).length;
  }
  function markRead(email) {
    const e = String(email || "").toLowerCase(); if (!e) return { ok: false };
    const p = readPtr(); p[e] = new Date(now()).toISOString();
    fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(readFile + ".tmp", JSON.stringify(p)); fs.renameSync(readFile + ".tmp", readFile);
    return { ok: true };
  }
  return { add, list, dismiss, unread, markRead, cheers, cheerSeen };
}

module.exports = { createEvents, KEEP_DAYS, MAX_PER_PERSON };
