/*
 * whatsnew.js - the "What's new" card on the hub's home page (2026-10-24).
 *
 * `whatsnew.json` (committed, next to package.json) is the changelog the family sees: each entry is written for them, in plain words, and ships
 * with the code, so it appears the moment the change is deployed. The /deploy skill adds an entry for anything a person would notice.
 *
 * Per person (by Access email): what they have not dismissed yet. Dismiss remembers the newest entry id the person has been shown
 * (data/whatsnew-seen.json), so later entries show again and older ones never do. Someone who has never dismissed sees only the last
 * RECENT_DAYS days, at most MAX_SHOWN entries, so a new login is not handed the whole history.
 *
 *   entry: { id: "2026-10-24-03", date: "2026-10-24", title, text, link?: "/vehicles/", access?: "adults" | "private" }
 * Ids sort as text; a new entry's id must be greater than every older one.
 */
const fs = require("fs");
const path = require("path");

const RECENT_DAYS = 14;
const MAX_SHOWN = 8;

const clean = (v, n) => String(v ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);

function createWhatsNew(o = {}) {
  const file = o.file || process.env.WHATSNEW_FILE || path.join(__dirname, "..", "whatsnew.json");
  const seenFile = o.seenFile || process.env.WHATSNEW_SEEN_FILE || path.join(__dirname, "..", "data", "whatsnew-seen.json");
  const today = o.today || (() => new Date().toISOString().slice(0, 10));

  const readJson = (f, dflt) => { try { return JSON.parse(fs.readFileSync(f, "utf8").replace(/^﻿/, "")); } catch { return dflt; } };
  const entries = () => (Array.isArray(readJson(file, [])) ? readJson(file, []) : [])
    .filter((e) => e && /^\d{4}-\d{2}-\d{2}-\d{2}$/.test(String(e.id)) && clean(e.title, 80))
    .map((e) => ({ id: String(e.id), date: String(e.id).slice(0, 10), title: clean(e.title, 80), text: clean(e.text, 300),
      link: /^\/[a-z0-9_\-/.#?=&]*$/i.test(String(e.link || "")) ? String(e.link) : null, access: ["adults", "private"].includes(e.access) ? e.access : null }))
    .sort((a, b) => b.id.localeCompare(a.id));

  // The extended family only hears about the apps they can open (an entry whose link goes into Games, Family Tree or Message Grammy).
  const EXT_LINK = new RegExp(`^/(${require("./apps").filter((a) => a.extended).map((a) => a.key).join("|")})/`);
  const allowed = (e, v) => v.extended ? !e.access && !!e.link && EXT_LINK.test(e.link) : !e.access || (e.access === "private" ? v.private : v.adults);

  // viewer = viewerFor(...). -> { items, through }  (through = the newest id the person has dismissed, or null)
  function forViewer(v) {
    const through = v.email ? (readJson(seenFile, {})[v.email] || null) : null;
    const cutoff = new Date(Date.parse(today() + "T00:00:00Z") - RECENT_DAYS * 864e5).toISOString().slice(0, 10);
    const items = entries().filter((e) => allowed(e, v) && (through ? e.id > through : e.date >= cutoff)).slice(0, MAX_SHOWN);
    return { items, through };
  }

  // Remember that this person has seen everything up to `through` (an entry id). Only ever moves forward, and only to an id that exists.
  function dismiss(v, through) {
    if (!v.email) return { status: 400, error: "Sign in to dismiss it." };
    const known = entries().find((e) => e.id === String(through));
    if (!known) return { status: 400, error: "No such entry." };
    const seen = readJson(seenFile, {});
    if (seen[v.email] && seen[v.email] >= known.id) return { ok: true };
    seen[v.email] = known.id;
    fs.mkdirSync(path.dirname(seenFile), { recursive: true });
    const tmp = `${seenFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(seen, null, 2));
    fs.renameSync(tmp, seenFile);                         // never leave half a file for the next reader
    return { ok: true };
  }

  // HB2-12: everything this person may see, newest first, however old and whether or not it was dismissed (the history page).
  function history(v) { return entries().filter((e) => allowed(e, v)); }

  return { forViewer, dismiss, entries, history };
}

module.exports = { createWhatsNew, whatsNew: createWhatsNew(), RECENT_DAYS, MAX_SHOWN };
