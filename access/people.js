/*
 * people.js - who is who, for every Node app (2026-10-28). The ONE reader of access\people.json; the Python apps use people.py,
 * which reads the same file with the same rules.
 *
 *   private  Alex only            (Picks, Recomp, Grammy admin, Deals, Remodel, Turf, Ride, the Tech page)
 *   adult    Alex + Sam        (Ledger, Binder, Smart Home buttons, Grades for all three students, ...)
 *   kid      the family level    (sees only what is open to everyone; Grades shows them their own student)
 *
 * Alex is private AND an adult. The file is re-read when it changes (no restart). A missing or broken file keeps the last good
 * copy, and with none the built-in Alex + Sam, so a bad edit can lock the kids out but never lets anyone in.
 * PEOPLE_FILE points a test at its own copy.
 */
const fs = require("fs");
const path = require("path");

const FILE = () => process.env.PEOPLE_FILE || path.join(__dirname, "people.json");
const LEVELS = ["private", "adult", "kid"];
const BUILT_IN = [
  { email: "alex@example.com", name: "Alex", level: "private" },
  { email: "sam@example.com", name: "Sam", level: "adult" },
];

function clean(list) {
  const out = [], seen = new Set();
  for (const p of Array.isArray(list) ? list : []) {
    const email = String((p && p.email) || "").trim().toLowerCase();
    const name = String((p && p.name) || "").trim();
    if (!/^[^@\s]+@[^@\s]+$/.test(email) || !name || !LEVELS.includes(p.level) || seen.has(email)) continue;
    seen.add(email);
    out.push({ email, name, level: p.level, private: p.level === "private", adult: p.level !== "kid", kid: p.level === "kid" });
  }
  return out;
}

// The "extended" list (2026-11-23, Alex's brothers and more): a SEPARATE array in the same file, so nobody in it ever shows up in
// people() (chores, to-dos, grades, gift lists, the Games wall ...). Only the hub and the apps opened to them (apps.js `extended: true`:
// Games, Family Tree, Message Grammy) look here, through findAny / nameOfAny. Someone in both lists counts as the household person.
function cleanExtended(list, household) {
  const out = [], seen = new Set(household.map((p) => p.email));
  for (const p of Array.isArray(list) ? list : []) {
    const email = String((p && p.email) || "").trim().toLowerCase();
    const name = String((p && p.name) || "").trim();
    if (!/^[^@\s]+@[^@\s]+$/.test(email) || !name || seen.has(email)) continue;
    seen.add(email);
    out.push({ email, name, level: "extended", private: false, adult: false, kid: false, extended: true });
  }
  return out;
}

let cached = { key: null, list: clean(BUILT_IN), extended: [] };
function load() {
  const file = FILE();
  try {
    const st = fs.statSync(file);
    const key = `${file}|${st.mtimeMs}|${st.size}`;
    if (cached.key === key) return cached;
    const json = JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, ""));
    const list = clean(json.people);
    // A file with nobody private in it is a broken file, not a decision.
    if (list.some((p) => p.private)) cached = { key, list, extended: cleanExtended(json.extended, list) };
    else cached = { ...cached, key };
  } catch { /* keep the last good copy */ }
  return cached;
}
const people = () => load().list;
const extended = () => load().extended;

const norm = (email) => String(email || "").trim().toLowerCase();
const find = (email) => { const e = norm(email); return e ? people().find((p) => p.email === e) || null : null; };
const nameOf = (email) => (find(email) || {}).name || null;
// Household first, then the extended family. ONLY for the apps opened to the extended family (Games, Family Tree, Message Grammy).
const findAny = (email) => { const e = norm(email); return e ? find(e) || extended().find((p) => p.email === e) || null : null; };
const nameOfAny = (email) => (findAny(email) || {}).name || null;
// "private" -> Alex's list; "adults" -> Alex + Sam; "everyone" -> every listed person.
const emails = (which) => people().filter((p) => which === "everyone" || (which === "private" ? p.private : p.adult)).map((p) => p.email);

module.exports = { people, find, nameOf, emails, extended, findAny, nameOfAny, LEVELS };
