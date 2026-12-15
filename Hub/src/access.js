/*
 * access.js - who may see what. The ONE place for it: the hub (server.js) and the household assistant
 * (C:\Apps\Assistant) both load this file, so they cannot disagree (2026-10-18).
 *
 *   private  Alex only            (Picks, Recomp, Grammy, Deals, Remodel, Turf, Ride, the Tech page)
 *   adults   Alex + Sam        (Ledger, Binder)
 *   neither  the whole family
 *   extended the extended family (people.json "extended"): ONLY apps with extended: true (Games, Family Tree, Message Grammy)
 *
 * Since 2026-10-28 WHO is Alex / Sam / a kid lives in C:\Apps\access\people.json (read by access\people.js, shared with
 * every other app); this file only turns a person into a viewer.
 */
const path = require("path");
const P = require(process.env.PEOPLE_MODULE || path.join(__dirname, "..", "..", "access", "people"));

// Local testing only: treat a missing email as the private viewer.
const DEV_PRIVATE = process.env.HUB_DEV_PRIVATE === "1";

function viewerFor(email) {
  const e = (email || "").trim().toLowerCase();
  const p = e ? P.find(e) : null;
  // The extended family (people.json "extended", 2026-11-23): known by name, but they see only the apps marked extended: true.
  const x = e && !p && P.findAny ? P.findAny(e) : null;
  const v = {
    email: e || null,
    name: p ? p.name : x ? x.name : null,
    private: e ? !!(p && p.private) : DEV_PRIVATE,
    adults: e ? !!(p && p.adult) : DEV_PRIVATE,
  };
  if (x) v.extended = true;
  return v;
}

// app = an entry of apps.js; v = viewerFor(...)
// paused: true in apps.js switches an app off for everyone (tile, Today, search, proxy) without deleting it.
// An extended-family viewer is an ALLOWLIST: only apps with extended: true, whatever else the app says.
const canSee = (app, v) => !app.paused && (v.extended ? app.extended === true : (!app.private || v.private) && (!app.adults || v.adults));

module.exports = { viewerFor, canSee };
