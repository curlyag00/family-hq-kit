/*
 * year.js - "Your 2026", a year in review for each person (overnight queue, grilled 2026-12-09).
 *
 * Each app that has something to say opts in with `year: "/api/year"` in apps.js and answers
 *   GET /api/year?y=YYYY  (as the viewer: the hub sends the signed viewer headers)
 *   -> { cards: [{ big, small }], family: [{ big, small }] }
 * `cards` = the viewer's OWN year in that app; `family` = household totals (no names, no one person's numbers). Both may be empty;
 * an app with no cards for this person is skipped. The hub asks only apps this viewer may see (canSee), gives each 4 s, and treats
 * the answer as untrusted: text cleaned, at most MAX_CARDS per list, and any card that talks about money is dropped.
 *
 * NEVER money (Alex): Ledger, Picks, Deals, Remodel and Recomp are refused here even if someone adds `year` to their entry
 * (test/year.test.js fails if one is wired in). The extended family gets Games only and no family totals; a kid gets their own
 * stack and the family totals; Alex and Sam also get the "Parker family" stack (the same totals, shown as their own stack).
 */
const NO_YEAR = new Set(["ledger", "picks", "deals", "remodel", "recomp", "grammy", "scrutiny", "grammymsg"]);
const MONEY = /[$€£¢]|\b(cents?|dollars?|money|bankroll|spent|spend|paid|pay|price|cost|costs|budget|wager(ed)?|bet|bets|profit|net worth)\b/i;
const TEXT = /[\u0000-\u001f\u007f<>]/g;
const MAX_CARDS = 6;
const TIMEOUT_MS = 4000;
const clean = (v, n) => String(v ?? "").replace(TEXT, " ").replace(/\s+/g, " ").trim().slice(0, n);

function cleanCards(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const c of list) {
    if (!c || typeof c !== "object") continue;
    const big = clean(c.big, 40), small = clean(c.small, 140);
    if (!big || !small || MONEY.test(big) || MONEY.test(small)) continue;
    out.push({ big, small });
    if (out.length >= MAX_CARDS) break;
  }
  return out;
}

// Which apps this viewer's stack is built from: opted in, not a money app, visible to them; the extended family gets Games only.
function yearApps(apps, v, canSee) {
  return apps.filter((a) => a.year && !NO_YEAR.has(a.key) && canSee(a, v) && (!v.extended || a.key === "games"));
}

// The year a stack defaults to: last year in January, this year otherwise (the card shows Dec 26 - Jan 31).
const defaultYear = (todayIso) => (todayIso.slice(5, 7) === "01" ? Number(todayIso.slice(0, 4)) - 1 : Number(todayIso.slice(0, 4)));
// The home-page card's window: Dec 26 to Jan 31 (Central dates). -> the year it is about, or null.
function cardYear(todayIso) {
  const md = todayIso.slice(5);
  if (md >= "12-26") return Number(todayIso.slice(0, 4));
  if (md <= "01-31") return Number(todayIso.slice(0, 4)) - 1;
  return null;
}

// deps: { apps, canSee, headers(email), fetchImpl? } -> { year, name, mine: [{key,name,cards}], family: [{key,name,cards}], skipped: [...] }
async function assemble(year, v, deps) {
  const fetchImpl = deps.fetchImpl || ((...a) => fetch(...a));
  const list = v.email && v.name ? yearApps(deps.apps, v, deps.canSee) : [];
  const skipped = [];
  const answers = await Promise.all(list.map(async (a) => {
    try {
      const r = await fetchImpl(`${a.target}${a.year}?y=${year}`, { headers: deps.headers(v.email), signal: AbortSignal.timeout(deps.timeoutMs || TIMEOUT_MS) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      return { a, cards: cleanCards(j && j.cards), family: v.extended ? [] : cleanCards(j && j.family) };
    } catch (e) {
      skipped.push({ app: a.key, error: e.name === "TimeoutError" ? "timeout" : String(e.message || e).slice(0, 80) });
      return null;
    }
  }));
  const ok = answers.filter(Boolean);
  return {
    year, name: v.name || null,
    mine: ok.filter((x) => x.cards.length).map((x) => ({ key: x.a.key, name: x.a.name, cards: x.cards })),
    family: ok.filter((x) => x.family.length).map((x) => ({ key: x.a.key, name: x.a.name, cards: x.family })),
    family_stack: !!(v.private || v.adults),   // Alex and Sam: "Parker family <year>" as its own stack
    skipped,
  };
}

// The one push on Dec 26 ("Your 2026 is ready"): due from 10:00 Central on Dec 26 to the end of Dec 31, once a year.
// central = { date: "YYYY-MM-DD", min: minutes since midnight }; sent = the state file's { "2026": "<iso>" }.
function pushDue(central, sent) {
  const y = central.date.slice(0, 4), md = central.date.slice(5);
  if (md < "12-26" || (md === "12-26" && central.min < 600)) return null;
  return sent && sent[y] ? null : Number(y);
}

module.exports = { assemble, cleanCards, yearApps, cardYear, defaultYear, pushDue, NO_YEAR, MONEY };
