/*
 * home-core.js - the plain decisions behind the hub home page's v3 look (Visual polish v3, 2026-12-05). No DOM, so
 * Hub/test/home-core.test.js runs it in Node; index.html does the fetching and drawing.
 *   heroOf(today)  -> what the headline card shows: the next thing that needs you, the counts, and how much of today is done.
 *   tileOf(app)    -> one app tile: its emoji, the status pill (only for a warning or a problem) and its one line.
 *   iconHtml(key, emoji) -> the tile's line icon (symbol "app-<key>" of shared/icons/apps.svg, which nav.js loads into the page) with the
 *                    emoji as the fallback shown until / unless the sprite loads (2026-12-09, "Line icons"; same markup as nav.js famIcon).
 *   adventureOf(trip) -> the "Our next adventure" card's lines (2026-12-09), or null for no card.
 *   critterSvg(c)  -> the house critter's drawing (2026-12-13, src/critter.js): c = { mood, stage, trait, sprint }; colours are tokens only.
 */
(function (root) {
  "use strict";

  // Same emoji as the top bar (shared/nav.js APPS); test/home-core.test.js checks every app in src/apps.js has one.
  var ICON = {
    parkday: "🎢",
    hub: "🧩", house: "🏡", remodel: "🔨", turf: "🌱", aquarium: "🐠", ride: "🚴", trips: "🧳", tracks: "👟", energy: "⚡", todo: "✅",
    games: "🎲", chores: "🧩", recipes: "🍳", run: "🏃", grades: "🎓", smarthome: "💡", binder: "📒", vehicles: "🚙", familytree: "🌳", hottub: "♨️", quiz: "❓", dreams: "🌙",
    deals: "🏷", picks: "🎯", ledger: "💰", recomp: "💪", grammy: "👵", grammymsg: "💌", scrutiny: "💽", media: "🎬", tech: "🖥️", taxes: "🧾" };

  function open(list) { return (list || []).filter(function (i) { return !i.done; }); }

  // The headline card. next = the first open overdue item, else the first open one today, else the first this week (null: nothing at all).
  function heroOf(d) {
    d = d || {};
    var over = open(d.overdue), todayAll = d.today || [], todayOpen = open(todayAll), week = open(d.week);
    var next = over[0] || todayOpen[0] || week[0] || null;
    var group = over[0] ? "overdue" : todayOpen[0] ? "today" : week[0] ? "week" : "";
    var total = todayAll.length, done = total - todayOpen.length;
    return {
      next: next, group: group,
      overdue: over.length, today: todayOpen.length, week: week.length,
      done: done, total: total, pct: total ? Math.round((done / total) * 100) : 0,
      clear: !over.length && !todayOpen.length,
    };
  }

  // A tile's pill: the worst stat with a tone ("bad" first, then "warn"), as "<value> <label>". Good / plain stats get no pill: quiet is the default.
  function pillOf(app) {
    if (app.error) return { cls: "warn", text: "Not answering" };
    var stats = Array.isArray(app.stats) ? app.stats : [];
    var pick = null;
    ["bad", "warn"].some(function (tone) {
      pick = stats.find(function (s) { return Array.isArray(s) && s[2] === tone && s[0] !== 0 && s[0] !== "0"; }) || null;
      return !!pick;
    });
    if (!pick) return null;
    return { cls: pick[2] === "bad" ? "warn" : "todo", text: (String(pick[0]) + " " + String(pick[1] || "")).trim() };
  }

  function iconHtml(key, emoji) {
    var k = String(key || "").replace(/[^a-z0-9_-]/gi, "");
    return '<svg class="famic" aria-hidden="true" focusable="false"><use href="#app-' + k + '"></use></svg><span class="famemo">' + (emoji || "") + "</span>";
  }

  function tileOf(app) {
    app = app || {};
    return {
      key: app.key, name: app.name, icon: ICON[app.key] || "▫️", pill: pillOf(app),
      text: app.error ? "" : String(app.note || app.blurb || ""),
      tag: app.private ? "only you" : app.adults ? "adults" : "",
    };
  }

  // "Our next adventure" card (2026-12-09) from /_hub/adventure's trip, or null (no card). Before: kicker, name, dates, "in N days";
  // during: "On the <name> · day X of Y". plain = no cover photo (the blue design).
  var MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function shortDay(s) { var p = String(s || "").split("-"); return p.length === 3 ? MON[Number(p[1]) - 1] + " " + Number(p[2]) : ""; }
  function datesOf(a, b) {
    if (!a) return "";
    if (!b || a === b) return shortDay(a) + ", " + a.slice(0, 4);
    var same = a.slice(0, 7) === b.slice(0, 7);
    return shortDay(a) + "–" + (same ? String(Number(b.slice(8, 10))) : shortDay(b)) + ", " + b.slice(0, 4);
  }
  function adventureOf(t) {
    if (!t || !t.name) return null;
    var on = t.on_trip && t.on_trip.day && t.on_trip.of;
    var d = t.days_to;
    return {
      kicker: on ? "On the trip now" : "Our next adventure",
      title: on ? "On the " + t.name + " · day " + t.on_trip.day + " of " + t.on_trip.of : t.name,
      dates: datesOf(t.start_on, t.end_on),
      when: on ? "" : d === 0 ? "today" : d === 1 ? "tomorrow" : d > 1 ? "in " + d + " days" : "",
      cover: t.cover || null, plain: !t.cover, link: t.link || "/trips/",
      mountain: t.mountain || "",   // a ski trip within 7 days: "Angel Fire summit Sat: 38°/16°, 3" new snow" (2026-12-09)
    };
  }


  // ---------------------------------------------------------------- The house critter (2026-12-13). One SVG, its moods drawn with tokens
  // (style="fill:var(--x)"), so both themes work. stage 1..5 = its size this year; trait = what it is growing into (proud: a crown,
  // rosy: cheeks, speedy: stripes, chubby: wider, round: as drawn). The page adds class "sprint" to run it round its box after a run.
  var CRITTER_MOODS = ["hungry", "fed", "fat", "smug", "pink", "asleep", "away"];
  var CRITTER_SAYS = { hungry: "a little hungry", fed: "fed and happy", fat: "very full", smug: "looking smug", pink: "pink and warm", asleep: "asleep", away: "away on a trip" };
  function critterLabel(c) { c = c || {}; return "The house critter, " + (CRITTER_SAYS[c.mood] || CRITTER_SAYS.hungry); }
  function critterSvg(c) {
    c = c || {};
    var m = CRITTER_MOODS.indexOf(c.mood) >= 0 ? c.mood : "hungry";
    var st = Math.min(5, Math.max(1, Math.round(Number(c.stage) || 1)));
    var k = 0.7 + 0.1 * st;   // 0.8 .. 1.2
    var wide = (m === "fat" ? 1.3 : 1) * (c.trait === "chubby" ? 1.1 : 1);
    var rx = 26 * wide, ry = m === "fat" ? 24 : 22;
    var body = m === "pink" ? "var(--pink)" : "var(--mint)";
    var f = function (col) { return ' style="fill:' + col + '"'; };
    var s = function (col, w) { return ' style="fill:none;stroke:' + col + ';stroke-width:' + (w || 2.2) + ';stroke-linecap:round"'; };
    var cx = 60, cy = 62, ey = cy - 6, ex = 10;
    var eyes;
    if (m === "asleep" || m === "fat") eyes = '<path d="M' + (cx - ex - 4) + " " + ey + " q4 4 8 0 M" + (cx + ex - 4) + " " + ey + ' q4 4 8 0"' + s("var(--bg)") + "/>";
    else if (m === "fed") eyes = '<path d="M' + (cx - ex - 4) + " " + (ey + 2) + " q4 -5 8 0 M" + (cx + ex - 4) + " " + (ey + 2) + ' q4 -5 8 0"' + s("var(--bg)") + "/>";
    else if (m === "smug") eyes = '<path d="M' + (cx - ex - 4) + " " + ey + " h8 a4 4 0 0 1 -8 0 M" + (cx + ex - 4) + " " + ey + ' h8 a4 4 0 0 1 -8 0"' + f("var(--bg)") + "/>";
    else eyes = '<circle cx="' + (cx - ex) + '" cy="' + ey + '" r="3.6"' + f("var(--bg)") + '/><circle cx="' + (cx + ex) + '" cy="' + ey + '" r="3.6"' + f("var(--bg)") + "/>";
    var my = cy + 6, mouth;
    if (m === "hungry") mouth = '<ellipse cx="' + cx + '" cy="' + (my + 1) + '" rx="2.6" ry="3.2"' + f("var(--bg)") + "/>";
    else if (m === "smug") mouth = '<path d="M' + (cx - 5) + " " + my + " q6 4 11 -2" + '"' + s("var(--bg)") + "/>";
    else if (m === "asleep") mouth = '<path d="M' + (cx - 3) + " " + (my + 1) + " h6" + '"' + s("var(--bg)") + "/>";
    else mouth = '<path d="M' + (cx - 6) + " " + my + " q6 6 12 0" + '"' + s("var(--bg)") + "/>";
    var extra = "";
    if (m === "pink" || c.trait === "rosy") extra += '<circle cx="' + (cx - 17) + '" cy="' + (cy + 3) + '" r="3.4"' + f("var(--rose)") + ' opacity=".7"/><circle cx="' + (cx + 17) + '" cy="' + (cy + 3) + '" r="3.4"' + f("var(--rose)") + ' opacity=".7"/>';
    if (c.trait === "speedy") extra += '<path d="M' + (cx - 8) + " " + (cy + 14) + " l4 -6 M" + cx + " " + (cy + 15) + " l4 -6 M" + (cx + 8) + " " + (cy + 14) + ' l4 -6"' + s("var(--sky)", 2) + "/>";
    if (c.trait === "proud") extra += '<path d="M' + (cx - 9) + " " + (cy - ry + 2) + " l2 -9 l5 5 l2 -7 l2 7 l5 -5 l2 9 z" + '"' + f("var(--gold)") + "/>";
    var ears = '<path d="M' + (cx - 18) + " " + (cy - 16) + " l-4 -12 l12 6 z M" + (cx + 18) + " " + (cy - 16) + " l4 -12 l-12 6 z" + '"' + f(body) + "/>";
    var legs = c.trait === "speedy" ? 8 : 5;
    var feet = '<rect x="' + (cx - 14) + '" y="' + (cy + ry - 4) + '" width="8" height="' + legs + '" rx="3"' + f(body) + '/><rect x="' + (cx + 6) + '" y="' + (cy + ry - 4) + '" width="8" height="' + legs + '" rx="3"' + f(body) + "/>";
    var me = '<g transform="translate(' + cx + " " + cy + ") scale(" + k + ") translate(" + (-cx) + " " + (-cy) + ')">' + ears + feet +
      '<ellipse cx="' + cx + '" cy="' + cy + '" rx="' + rx + '" ry="' + ry + '"' + f(body) + "/>" + eyes + mouth + extra + "</g>";
    var scene = "";
    if (m === "asleep") scene += '<text x="' + (cx + 22) + '" y="' + (cy - 24) + '" font-size="12" font-weight="700"' + f("var(--muted)") + '>z</text><text x="' + (cx + 30) + '" y="' + (cy - 34) + '" font-size="9" font-weight="700"' + f("var(--muted)") + ">z</text>";
    if (m === "pink") scene += '<path d="M' + (cx - 8) + " 20 q-4 -5 0 -10 M" + cx + " 18 q-4 -5 0 -10 M" + (cx + 8) + ' 20 q-4 -5 0 -10"' + s("var(--muted)", 1.6) + "/>";
    if (m === "away") scene += '<g><rect x="84" y="64" width="26" height="20" rx="3"' + f("var(--copper)") + '/><path d="M91 64 v-5 h12 v5"' + s("var(--copper)", 2.4) + '/><rect x="84" y="72" width="26" height="2.5"' + f("var(--oak)") + "/></g>";
    return '<svg class="critter-svg" viewBox="0 0 120 100" width="100%" height="100%" role="img" aria-label="' + critterLabel(c) + '">' +
      '<rect x="3" y="3" width="114" height="94" rx="14"' + s("var(--line)", 1.5) + "/>" + scene +
      '<g class="cr-move">' + me + "</g></svg>";
  }

  var api = { ICON: ICON, iconHtml: iconHtml, heroOf: heroOf, tileOf: tileOf, pillOf: pillOf, adventureOf: adventureOf,
    critterSvg: critterSvg, critterLabel: critterLabel, CRITTER_MOODS: CRITTER_MOODS };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.HomeCore = api;
})(this);
