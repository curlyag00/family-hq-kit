/*
 * dedupe.js - one line per real-world thing on Today (2026-10-30, Step 5 of the expert review).
 *
 * A Gmail suggestion (source "inbox") can describe something an app already shows: a booking Trips holds, a payment Remodel lists. When an
 * inbox suggestion has the same title (ignoring case and punctuation) and the same due date as an item from another source, it is dropped and
 * the app's own row stays (it comes first in the list and has the buttons). Only inbox suggestions are ever dropped: two apps may share a title,
 * and one app may list twins on purpose (two "Kitchen paint" days).
 */
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function dedupeAcrossApps(items) {
  const seen = new Map();   // "title|due" -> the source of the first one kept
  const out = [];
  for (const i of items) {
    const key = `${norm(i.title)}|${i.due || ""}`;
    const src = i.app || "";
    if (src === "inbox" && norm(i.title) && seen.has(key) && seen.get(key) !== src) continue;
    if (!seen.has(key)) seen.set(key, src);
    out.push(i);
  }
  return out;
}

module.exports = { dedupeAcrossApps, norm };
