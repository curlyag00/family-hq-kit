/*
 * tiles.js - each person's own order of the apps, and the ones they hide (2026-10-24). Saved by Access email in data/tile-prefs.json.
 *
 * It only changes what is SHOWN: the home page tiles and the top bar. A hidden app is still one search or one link away, and nothing here
 * touches who may open what (that is access.js). Keys the person may not see, or that no longer exist, are dropped when saving and ignored on read.
 */
const fs = require("fs");
const path = require("path");

const KEY = /^[a-z0-9]{2,30}$/;
const MAX = 60;

function createTiles(o = {}) {
  const file = o.file || process.env.TILE_PREFS_FILE || path.join(__dirname, "..", "data", "tile-prefs.json");
  const readAll = () => { try { const j = JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, "")); return j && typeof j === "object" ? j : {}; } catch { return {}; } };

  // known = the keys this person may see (apps they can open, plus tech / media for Alex). -> { order, hidden } with only known keys.
  function get(email, known) {
    const mine = (email && readAll()[email]) || {};
    const ok = (k) => typeof k === "string" && known.has(k);
    return { order: uniq((mine.order || []).filter(ok)), hidden: uniq((mine.hidden || []).filter(ok)) };
  }

  // -> { ok: true, order, hidden } | { status, error }
  function set(email, body, known) {
    if (!email) return { status: 400, error: "Sign in to arrange the apps." };
    const b = body && typeof body === "object" ? body : {};
    const clean = (v) => uniq((Array.isArray(v) ? v : []).slice(0, MAX).filter((k) => typeof k === "string" && KEY.test(k) && known.has(k)));
    const order = clean(b.order), hidden = clean(b.hidden).filter((k) => k !== "hub");
    const all = readAll();
    if (!order.length && !hidden.length) delete all[email]; else all[email] = { order, hidden };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(all, null, 2));
    fs.renameSync(tmp, file);                              // never leave half a file for the next reader
    return { ok: true, order, hidden };
  }
  return { get, set };
}
const uniq = (a) => [...new Set(a)];

// Default order when a person has not arranged the apps. Decided here on the server, never from anything the client says.
// STATIC since 2026-11-28 (Alex: "Hub, games, picks, then alphabetical order after that"). It no longer follows what each person opens most
// (usage.js still counts visits; nothing orders by them) and kids no longer get To-do and Chores pulled up. The Hub pill is always first (nav.js),
// then Games, then Picks (Alex only), To-do, Ledger (Alex + Sam) (Alex, 2026-11-28: "Hub, games, picks, to do, ledger...from there go
// alphabetical"), then every other app A to Z by the name on its top-bar button. A saved Arrange still wins; hidden apps are
// untouched; it only reorders, no app is ever added, removed or hidden by it.
const FIRST = ["games", "picks", "todo", "ledger"];
// Top-bar names (shared/nav.js) where they differ from the key, so the order matches what people read on the buttons.
const LABEL = { aquarium: "Fish", turf: "Turf", recomp: "Body", scrutiny: "Disks", grammymsg: "Say hi", familytree: "Family Tree",
  hottub: "Hot Tub", smarthome: "Smart Home", todo: "To-do", parkday: "Park Day" };
const label = (k) => LABEL[k] || k;
function staticOrder(known) {
  const rest = [...known].filter((k) => k !== "hub" && !FIRST.includes(k)).sort((a, b) => label(a).localeCompare(label(b), "en", { sensitivity: "base" }));
  return [...FIRST.filter((k) => known.has(k)), ...rest];
}
function withDefault(prefs, v, known) {
  if (prefs.order.length) return prefs;
  const order = staticOrder(known);
  return order.length ? { ...prefs, order, default_order: true } : prefs;
}

// HB-8: an app's /api/summary may carry spark: [numbers] for a tiny trend line under its tile. Up to 30 finite numbers or nothing.
function cleanSpark(a) {
  if (!Array.isArray(a) || a.length < 2 || a.length > 30) return undefined;
  return a.every((n) => typeof n === "number" && Number.isFinite(n)) ? a : undefined;
}

module.exports = { createTiles, tiles: createTiles(), withDefault, staticOrder, cleanSpark };
