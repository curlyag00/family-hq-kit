/*
 * critter.js - the house critter, step 1 (overnight queue, dream 2026-12-13-r1-06): a small drawn creature in a corner of Family HQ's
 * front page, seen by the household. It eats the hub's event feed (src/events.js hands every event to `eat` through `onAdd`):
 *
 *   an approved chore        chores, key chore-ok-<job> (the "Approved" push)          -> a crumb   (fed for a day)
 *   a run                    tracks, key tracks-run-<id> (house event, Tracks)          -> a sprint around its box (2 h)
 *   a game win               games, a kid's daily-win cheer games-<puzzle>-<day>, or
 *                            the "You won at ..." match push (key games-match-<id>)     -> smug      (6 h)
 *   a recipe marked made     recipes, key recipes-made-<id> (house event, Recipes)      -> fat       (a day)
 *   a hot tub soak           hottub, key hottub-soak-<id> (house event, Hot Tub)        -> pink      (6 h)
 *
 * The newest of pink / fat / smug still inside its window decides the look; otherwise fed (a crumb in the last day) or hungry.
 * Two rules sit above that: the whole household on a Trips trip = away (a packed suitcase and a postcard from the place), and Energy
 * saying the house is empty = asleep. It never says who fed it (nothing about a person is kept: only the kind, the time and the
 * source's own key, for de-duplication), never dies and never nags (hungry is a look, never a message).
 *
 * Growth: every meal adds points to its month (data/critter.json `months`); the year-to-date points pick its size (stage 1-5) and the
 * kind it ate most picks what it grows into. The "what I grew into this year" view shows in December for a year it lived through from
 * January (the first real one is December 2027).
 */
const fs = require("fs");
const path = require("path");

const KINDS = ["crumb", "sprint", "smug", "fat", "pink"];
const LASTS = { sprint: 2 * 3600e3, smug: 6 * 3600e3, pink: 6 * 3600e3, fat: 24 * 3600e3, crumb: 24 * 3600e3 };
const POINTS = { crumb: 1, sprint: 1, smug: 1, fat: 3, pink: 1 };
const STAGES = [0, 25, 75, 175, 350];   // year-to-date points at which stages 1..5 start
const KEEP_MEALS_MS = 3 * 864e5;
const KEEP_SEEN_MS = 3 * 864e5;
const TRAIT = { crumb: "round", sprint: "speedy", smug: "proud", fat: "chubby", pink: "rosy" };
const DAILY = /^games-(wordle|connections|strands|queens|wordsearch|crossword|quordle|octordle)-\d{4}-\d{2}-\d{2}$/;

// One event -> a kind, or null. Only the app, the key and (for a match push) the start of the title are read.
function classify(ev) {
  if (!ev || typeof ev !== "object") return null;
  const app = String(ev.app || ""), key = String(ev.key || ""), what = String(ev.what || "");
  if (app === "chores" && /^chore-ok-\d+$/.test(key)) return "crumb";
  if (app === "tracks" && /^tracks-run-\d+$/.test(key)) return "sprint";
  if (app === "games" && ev.cheer && DAILY.test(key)) return "smug";
  if (app === "games" && /^games-match-\d+$/.test(key) && /^You won at /.test(what)) return "smug";
  if (app === "recipes" && /^recipes-made-\d+$/.test(key)) return "fat";
  if (app === "hottub" && /^hottub-soak-\d+$/.test(key)) return "pink";
  return null;
}

// Months and years are the family's (America/Chicago), so a soak at 7 PM on Dec 31 counts in December.
const TZ = "America/Chicago";
const dayOf = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(ms));
const monthOf = (ms) => dayOf(ms).slice(0, 7);
const blankMonth = () => ({ crumb: 0, sprint: 0, smug: 0, fat: 0, pink: 0 });
const pointsOf = (m) => KINDS.reduce((s, k) => s + (Number(m && m[k]) || 0) * POINTS[k], 0);
const stageOf = (pts) => { let s = 1; for (let i = 0; i < STAGES.length; i++) if (pts >= STAGES[i]) s = i + 1; return s; };
// The kind it ate most (by points), ties broken by the order of KINDS; null with nothing eaten.
function topKind(m) {
  let best = null, bp = 0;
  for (const k of KINDS) { const p = (Number(m && m[k]) || 0) * POINTS[k]; if (p > bp) { best = k; bp = p; } }
  return best;
}

// The look, from the state and the context. ctx = { trip: { everyone, on, place } | null, empty: bool }.
function mood(state, nowMs, ctx = {}) {
  const meals = (state && state.meals) || [];
  const since = (k) => { let t = -Infinity; for (const m of meals) if (m.kind === k) t = Math.max(t, Date.parse(m.at)); return nowMs - t; };
  const ytd = yearPoints(state, monthOf(nowMs).slice(0, 4), monthOf(nowMs));
  const out = { mood: "hungry", sprint: since("sprint") <= LASTS.sprint, stage: stageOf(ytd.points), trait: ytd.top ? TRAIT[ytd.top] : null, postcard: null };
  if (ctx.trip && ctx.trip.everyone && ctx.trip.on) {
    out.mood = "away"; out.sprint = false;
    out.postcard = String(ctx.trip.place || "").replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, 80) || "somewhere fun";
    return out;
  }
  if (ctx.empty) { out.mood = "asleep"; out.sprint = false; return out; }
  let pick = null, pickAge = Infinity;
  for (const k of ["pink", "fat", "smug"]) { const age = since(k); if (age <= LASTS[k] && age < pickAge) { pick = k; pickAge = age; } }
  out.mood = pick || (since("crumb") <= LASTS.crumb ? "fed" : "hungry");
  return out;
}

function yearPoints(state, year, uptoMonth) {
  const all = blankMonth();
  for (const [m, c] of Object.entries((state && state.months) || {})) {
    if (m.slice(0, 4) !== String(year) || (uptoMonth && m > uptoMonth)) continue;
    for (const k of KINDS) all[k] += Number(c[k]) || 0;
  }
  return { points: pointsOf(all), top: topKind(all), totals: all };
}

// "What I grew into this year": twelve months, each with what it ate (counts by kind, no people), its points and the stage it ended the
// month at, and the year's result. show = December of a year it lived through from January.
function yearView(state, year, todayIso) {
  const y = Number(year);
  const months = [];
  let run = 0;
  for (let i = 1; i <= 12; i++) {
    const key = `${y}-${String(i).padStart(2, "0")}`;
    const c = { ...blankMonth(), ...(((state && state.months) || {})[key] || {}) };
    const pts = pointsOf(c); run += pts;
    months.push({ month: key, ate: Object.fromEntries(KINDS.map((k) => [k, Number(c[k]) || 0])), points: pts, stage: stageOf(run), top: topKind(c) });
  }
  const tot = yearPoints(state, y);
  const born = state && state.born ? String(state.born).slice(0, 10) : null;
  return {
    year: y, months, points: tot.points, stage: stageOf(tot.points), trait: tot.top ? TRAIT[tot.top] : null, totals: tot.totals,
    show: !!(born && born <= `${y}-01-31` && String(todayIso || "").slice(0, 7) === `${y}-12`),
  };
}

function createCritter({ dataDir, now = Date.now } = {}) {
  const file = path.join(dataDir, "critter.json");
  const read = () => {
    try { const j = JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, "")); if (j && typeof j === "object") return { meals: [], months: {}, seen: {}, ...j }; } catch { /* new */ }
    return { born: dayOf(now()), meals: [], months: {}, seen: {} };
  };
  const write = (s) => { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(file + ".tmp", JSON.stringify(s)); fs.renameSync(file + ".tmp", file); };

  // Called by events.js for every event. -> the kind eaten, or null. The same app + key is eaten once (a push and its retry, two recipients).
  function eat(ev) {
    const kind = classify(ev);
    if (!kind) return null;
    const t = now();
    let at = Date.parse(ev.at); if (!(at <= t + 6e4) || !(at > t - KEEP_MEALS_MS)) at = t;
    const s = read();
    const dk = `${ev.app}|${ev.key}`;
    for (const [k, when] of Object.entries(s.seen)) if (t - Date.parse(when) > KEEP_SEEN_MS) delete s.seen[k];
    if (s.seen[dk]) return null;
    s.seen[dk] = new Date(t).toISOString();
    s.meals = s.meals.filter((m) => t - Date.parse(m.at) <= KEEP_MEALS_MS);
    s.meals.push({ kind, at: new Date(at).toISOString() });
    const mk = monthOf(at);
    s.months[mk] = { ...blankMonth(), ...(s.months[mk] || {}) };
    s.months[mk][kind] += 1;
    write(s);
    return kind;
  }
  const state = () => read();
  const look = (ctx) => mood(read(), now(), ctx);
  const year = (y, todayIso) => yearView(read(), y, todayIso);
  // Makes sure the file exists, so `born` is the day the critter first came to the page.
  function touch() { if (!fs.existsSync(file)) write(read()); }
  return { eat, state, look, year, touch };
}

module.exports = { createCritter, classify, mood, yearView, stageOf, KINDS, LASTS, POINTS, STAGES, TRAIT };
