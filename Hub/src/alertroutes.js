/*
 * alertroutes.js - Alex picks who gets which alert (2026-12-02; Alex: "Notifications eventually need to go to all phones, but let me pick
 * which notification go to which login").
 *
 * Alerts that used to go "to Alex" by a fixed recipient (the Tech page, the UPS, Home Assistant, Picks, Deals, ...) now name an alert KIND
 * (KINDS below) when they ask the hub to push. The hub sends that kind to the people Alex ticked in the grid on /notifications/ (Alex only).
 * A kind nobody has ever changed goes where it always went: the caller's own `to` (still Alex in every client), or Alex when the caller
 * named nobody. So nothing changes until Alex flips a switch.
 *
 * Saved in data/push-routes.json: { kinds: { "<kind>": ["email", ...] } }. A kind always keeps at least one person (refused otherwise),
 * so an alert can never silently go nowhere. Only household people (access\people.json "people") can be ticked; the extended family never.
 * Quiet hours, urgency and each person's own mute still apply per person (notify.js); a person can mute a kind for themselves, never un-mute
 * one Alex did not give them.
 */
const fs = require("fs");
const path = require("path");

// key: what callers send; app: the hub app key used for the person's per-app mute and the Today feed when the caller gave none.
const KINDS = [
  { key: "tech", name: "HQ PC health and services", app: "tech", from: "Tech page, nightly update, Picks sports restarts, wall dashboard deploys" },
  { key: "ups", name: "Power cut (UPS)", app: "tech", from: "UPS watch" },
  { key: "drive-heat", name: "Drive temperature", app: "tech", from: "Drive heat watch" },
  { key: "home-assistant", name: "Home Assistant alerts", app: "smarthome", from: "Home Assistant (doors, leaks, alarm, appliances ...)" },
  { key: "laundry", name: "Laundry done", app: "smarthome", from: "Home Assistant (washer or dryer finished)" },
  { key: "fridge", name: "Fridge door open", app: "smarthome", from: "Home Assistant (LG says the fridge door was left open)" },
  { key: "storm", name: "Storm coming before a workout", app: "smarthome", from: "Smart Home (lightning before Camp Gladiator or a ride)" },
  { key: "picks", name: "Picks bets and prices", app: "picks", from: "Picks" },
  { key: "picks-refresh", name: "Picks data refresh problems", app: "picks", from: "Picks sports" },
  { key: "deals", name: "Deals price watches", app: "deals", from: "Deals" },
  { key: "trips-price", name: "Stay price drops", app: "trips", from: "Trips" },
  { key: "aquarium-danger", name: "Fish tank danger readings", app: "aquarium", from: "Aquarium" },
  { key: "vehicle-recall", name: "Vehicle safety recalls", app: "vehicles", from: "Vehicles" },
  { key: "party-guest", name: "Guest party started", app: "games", from: "Games" },
  { key: "puzzle-writer", name: "Puzzle writer problems", app: "games", from: "Games" },
  { key: "turf-plan", name: "Lawn plan tasks", app: "turf", from: "Turf" },
  { key: "park-feed", name: "Park Day feed check (no waits shown)", app: "parkday", from: "Park Day" },
];
const BY_KEY = new Map(KINDS.map((k) => [k.key, k]));
const isKind = (k) => typeof k === "string" && BY_KEY.has(k);

// people() -> the household list from access\people.js ([{ email, name, private, ... }]); extended family is never in it.
function createRoutes({ dataDir, people }) {
  const file = path.join(dataDir, "push-routes.json");
  const read = () => { try { const j = JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, "")); return j && typeof j.kinds === "object" && j.kinds ? j : { kinds: {} }; } catch { return { kinds: {} }; } };
  const write = (o) => { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(file + ".tmp", JSON.stringify(o, null, 2)); fs.renameSync(file + ".tmp", file); };
  const household = () => people().map((p) => ({ email: p.email, name: p.name, private: !!p.private }));
  const alexList = () => household().filter((p) => p.private).map((p) => p.email);

  // The stored row, cleaned to people still in the household; null when Alex never changed this kind (or everyone in it has left).
  function stored(kind) {
    const row = read().kinds[kind];
    if (!Array.isArray(row)) return null;
    const known = new Set(household().map((p) => p.email));
    const out = [...new Set(row.map((e) => String(e).toLowerCase()))].filter((e) => known.has(e));
    return out.length ? out : null;
  }
  // Who gets this kind. fallback = the caller's own recipients (today's behaviour), else Alex.
  function recipients(kind, fallback = []) {
    if (!isKind(kind)) return null;
    const s = stored(kind);
    if (s) return s;
    const f = [].concat(fallback || []).map((e) => String(e).trim().toLowerCase()).filter(Boolean);
    return f.length ? f : alexList();
  }
  // For the grid: who is ticked now (Alex by default).
  const current = (kind) => stored(kind) || alexList();
  function grid() {
    return { people: household().map(({ email, name }) => ({ email, name })),
      kinds: KINDS.map((k) => ({ key: k.key, name: k.name, from: k.from, to: current(k.key), changed: !!stored(k.key) })) };
  }
  function set({ kind, email, on } = {}) {
    if (!isKind(kind)) return { status: 400, error: "Unknown alert." };
    const e = String(email || "").trim().toLowerCase();
    if (!household().some((p) => p.email === e)) return { status: 400, error: "Only people in the household can get alerts." };
    const cur = new Set(current(kind));
    if (on === true) cur.add(e); else if (on === false) cur.delete(e); else return { status: 400, error: "Say on or off." };
    if (!cur.size) return { status: 400, error: "Someone has to get this alert. Tick another person first." };
    const all = read();
    const alex = alexList();
    // Back to exactly the default (Alex only): forget the row, so a later change to who Alex is still follows people.json.
    if (cur.size === alex.length && alex.every((d) => cur.has(d))) delete all.kinds[kind]; else all.kinds[kind] = [...cur];
    write(all);
    return { ok: true, ...grid() };
  }
  // Kinds this person currently gets (for their own settings page, where they may mute them).
  const kindsFor = (email) => KINDS.filter((k) => current(k.key).includes(String(email || "").toLowerCase()));

  return { recipients, grid, set, kindsFor, current };
}

module.exports = { createRoutes, KINDS, isKind, BY_KEY };
