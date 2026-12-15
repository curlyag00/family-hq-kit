/*
 * hidden.js - Today items a person has hidden for themselves (2026-10-25). Saved by Access email in data/hidden-items.json.
 *
 * It only changes what that person SEES on Today (and what the Morning brief is built from): the item stays in its app, and nobody else's page changes.
 * An entry is the item's id plus its due date, so an item that comes back with a new date (a recurring chore, a daily "overdue" line) shows again,
 * and entries are dropped after KEEP_DAYS so the file cannot grow forever. The title is kept only so the "Hidden" list can name what it holds.
 *
 * 2026-10-30: two more ways to get rid of something, because hiding one row hid one day (Lee's crew has a row per day, so tomorrow's came back):
 *  - snooze: a hide with an `until` date; it shows again on that date.
 *  - mute: a whole KIND of item ("remodel-schedule-*") from one app, kept in data/muted-kinds.json with no expiry until the person brings it back.
 *    The kind is the item's id without its trailing number / long hex part, so `remodel-schedule-12` and `remodel-schedule-13` are one kind.
 */
const fs = require("fs");
const path = require("path");

const KEEP_DAYS = 45;
const MAX_PER_PERSON = 300;
const MAX_MUTES = 100;
const MAX_SNOOZE_DAYS = 120;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const TAIL = /(\d+|[0-9a-f]{8,})$/i;
const plain = (v, n) => String(v ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const keyOf = (id, due) => `${id}|${due || ""}`;

// `remodel-schedule-12` -> `remodel-schedule-`; an id with no number on the end (`remodel-ledger-stale`) is its own kind.
function kindOf(id) {
  const s = String(id);
  const p = s.replace(TAIL, "");
  return p.endsWith("-") && p.length < s.length ? p : s;
}
// A kind covers an id if it is the same id, or the kind followed by only a number / long hex (so `turf-T` never swallows `turf-Tank-low`).
const covers = (kind, id) => id === kind || (id.startsWith(kind) && kind.endsWith("-") && /^(\d+|[0-9a-f]{8,})$/i.test(id.slice(kind.length)));

function createHidden(o = {}) {
  const file = o.file || process.env.HIDDEN_ITEMS_FILE || path.join(__dirname, "..", "data", "hidden-items.json");
  const mutesFile = o.mutesFile || process.env.MUTED_KINDS_FILE || path.join(path.dirname(file), "muted-kinds.json");
  const now = o.now || Date.now;
  const today = () => new Date(now()).toISOString().slice(0, 10);
  const readJson = (f) => { try { const j = JSON.parse(fs.readFileSync(f, "utf8").replace(/^﻿/, "")); return j && typeof j === "object" ? j : {}; } catch { return {}; } };
  const writeJson = (f, all) => {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const tmp = `${f}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(all, null, 2));
    fs.renameSync(tmp, f);                                 // never leave half a file for the next reader
  };
  const readAll = () => readJson(file);
  const writeAll = (all) => writeJson(file, all);
  const fresh = (e) => now() - Date.parse(e.at) < KEEP_DAYS * 864e5;
  // A snoozed entry only counts until its date.
  const active = (e) => fresh(e) && (!e.until || e.until > today());
  const myMutes = (email) => (email && readJson(mutesFile)[email]) || {};

  // -> { items: [{ id, due, title, app_name, until? }], muted: [{ prefix, example, app_name }] } newest first
  function list(email) {
    const mine = (email && readAll()[email]) || {};
    const items = Object.values(mine).filter(active).sort((a, b) => b.at.localeCompare(a.at))
      .map(({ id, due, title, app_name, until }) => ({ id, due, title, app_name, ...(until ? { until } : {}) }));
    const muted = Object.values(myMutes(email)).sort((a, b) => b.at.localeCompare(a.at)).map(({ prefix, example, app_name }) => ({ prefix, example, app_name }));
    return { items, muted };
  }

  // Takes today's items and returns them without this person's hidden, snoozed and muted ones, plus how many were left out.
  // An item dated TODAY is stored without a date (the page sends due null for it), because many apps date a standing item "today" every day
  // (a vacuum part, Lee's estimate suggestion, an overdue line): a hide on it then lasts until it stops being sent, or KEEP_DAYS. Snooze for a set time.
  function filter(email, items, todayIso = today()) {
    const mine = (email && readAll()[email]) || {};
    const mutes = Object.keys(myMutes(email));
    if (!Object.keys(mine).length && !mutes.length) return { items, hidden: 0 };
    let hidden = 0;
    const kept = items.filter((i) => {
      const e = mine[keyOf(i.id, i.due)] || (i.due === todayIso ? mine[keyOf(i.id, null)] : null);
      if ((e && active(e)) || mutes.some((k) => covers(k, String(i.id)))) { hidden++; return false; }
      return true;
    });
    return { items: kept, hidden };
  }

  // -> { ok: true } | { status, error }.  `until` (YYYY-MM-DD, tomorrow to MAX_SNOOZE_DAYS ahead) makes it a snooze.
  function hide(email, b) {
    if (!email) return { status: 400, error: "Sign in to hide things." };
    const id = plain(b && b.id, 200), due = b && ISO.test(String(b.due || "")) ? String(b.due) : null;
    if (!id) return { status: 400, error: "Nothing to hide." };
    let until = null;
    if (b && b.until != null) {
      const u = String(b.until);
      const max = new Date(now() + MAX_SNOOZE_DAYS * 864e5).toISOString().slice(0, 10);
      if (!ISO.test(u) || u <= today() || u > max) return { status: 400, error: "Pick a day between tomorrow and four months from now." };
      until = u;
    }
    const all = readAll();
    const mine = Object.fromEntries(Object.entries(all[email] || {}).filter(([, e]) => fresh(e)));
    if (Object.keys(mine).length >= MAX_PER_PERSON) return { status: 400, error: "Too many hidden items: bring some back first." };
    mine[keyOf(id, due)] = { id, due, title: plain(b.title, 160) || id, app_name: plain(b.app_name, 40), ...(until ? { until } : {}), at: new Date(now()).toISOString() };
    all[email] = mine;
    writeAll(all);
    return { ok: true };
  }

  function unhide(email, b) {
    if (!email) return { status: 400, error: "Sign in first." };
    const id = plain(b && b.id, 200), due = b && ISO.test(String(b.due || "")) ? String(b.due) : null;
    const all = readAll();
    if (all[email] && all[email][keyOf(id, due)]) {
      delete all[email][keyOf(id, due)];
      if (!Object.keys(all[email]).length) delete all[email];
      writeAll(all);
    }
    return { ok: true };
  }

  // Stop showing every item of this item's kind. -> { ok: true, prefix } | { status, error }
  function mute(email, b) {
    if (!email) return { status: 400, error: "Sign in to stop things showing." };
    const id = plain(b && b.id, 200);
    if (!id) return { status: 400, error: "Nothing to stop." };
    const prefix = kindOf(id);
    const all = readJson(mutesFile);
    const mine = all[email] || {};
    if (!mine[prefix] && Object.keys(mine).length >= MAX_MUTES) return { status: 400, error: "Too many stopped kinds: bring some back first." };
    mine[prefix] = { prefix, example: plain(b.title, 160) || id, app_name: plain(b.app_name, 40), at: new Date(now()).toISOString() };
    all[email] = mine;
    writeJson(mutesFile, all);
    return { ok: true, prefix };
  }

  function unmute(email, b) {
    if (!email) return { status: 400, error: "Sign in first." };
    const prefix = plain(b && b.prefix, 200);
    const all = readJson(mutesFile);
    if (all[email] && all[email][prefix]) {
      delete all[email][prefix];
      if (!Object.keys(all[email]).length) delete all[email];
      writeJson(mutesFile, all);
    }
    return { ok: true };
  }

  return { list, filter, hide, unhide, mute, unmute };
}

module.exports = { createHidden, kindOf, hidden: createHidden() };
