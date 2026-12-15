/*
 * home.js - where the house is, for every Node app (INT-5, 2026-11-05). The ONE reader of access\home.json (coordinates only, rounded to
 * 3 decimals, no street address). Before this, Turf, Around Town, the wall Dashboard and House each kept their own copy, and they had
 * drifted a little. Grammy is NOT the house: it shows Alex's parents' weather and keeps its own coordinates.
 *
 *   const home = require("../../access/home");
 *   home.get()   // { lat, lng, timezone, label }  (never throws; last good copy, then the built-in default)
 *
 * HOME_FILE points a test at its own copy. The file is re-read when it changes (no restart).
 */
const fs = require("fs");
const path = require("path");

const FILE = () => process.env.HOME_FILE || path.join(__dirname, "home.json");
const BUILT_IN = { lat: 32.934, lng: -97.229, timezone: "America/Chicago", label: "Maple Grove" };

let cached = null, cachedMtime = -1, cachedFile = null;

function clean(j) {
  const lat = Number(j && j.lat), lng = Number(j && j.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const timezone = typeof (j && j.timezone) === "string" && j.timezone.trim() ? j.timezone.trim() : BUILT_IN.timezone;
  const label = typeof (j && j.label) === "string" ? j.label.trim().slice(0, 60) : "";
  return { lat: r3(lat), lng: r3(lng), timezone, label };
}

function get() {
  const file = FILE();
  try {
    const m = fs.statSync(file).mtimeMs;
    if (cached && m === cachedMtime && file === cachedFile) return cached;
    const c = clean(JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, "")));
    if (c) { cached = c; cachedMtime = m; cachedFile = file; return c; }
  } catch { /* fall through to the last good copy */ }
  return cached || { ...BUILT_IN };
}

module.exports = { get, BUILT_IN };
