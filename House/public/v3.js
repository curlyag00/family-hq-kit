// v3.js - Visual polish v3 (2026-12-05): the plain decisions behind House's headline card and room tiles. Pure (UMD), tested in test/v3.test.js.
//   nextUp(tasks)    -> the job that needs you next: the most overdue, else the soonest due-soon, else the soonest on-track one (null: nothing started).
//   schedule(tasks)  -> { started, onTime, pct, overdue, soon, unstarted }: how many started jobs are not overdue (the ring).
//   roomIcon(name)   -> an emoji for a room tile, from words in its name.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.HouseV3 = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const live = (tasks) => (tasks || []).filter((t) => t && t.active !== 0 && t.active !== false);
  const byDays = (a, b) => (a.days_left ?? 1e9) - (b.days_left ?? 1e9);

  function nextUp(tasks) {
    const l = live(tasks);
    for (const s of ["overdue", "soon", "ok"]) {
      const g = l.filter((t) => t.status === s).sort(byDays);
      if (g.length) return g[0];
    }
    return null;
  }

  function schedule(tasks) {
    const l = live(tasks);
    const count = (s) => l.filter((t) => t.status === s).length;
    const started = l.filter((t) => t.status !== "unstarted").length;
    const overdue = count("overdue");
    return { started, onTime: started - overdue, pct: started ? Math.round(((started - overdue) / started) * 100) : 0, overdue, soon: count("soon"), unstarted: count("unstarted") };
  }

  const ROOMS = [[/kitchen/, "🍳"], [/dining/, "🍽️"], [/living|family|den/, "🛋️"], [/bath/, "🛁"], [/closet/, "👔"], [/bed|room$/, "🛏️"], [/laundry|utility/, "🧺"],
    [/garage/, "🚗"], [/attic|storage/, "📦"], [/outside|patio|yard|porch|deck|garden/, "🌳"], [/study|office/, "💻"], [/foyer|entry|hall/, "🚪"], [/not in a room/, "❔"]];
  function roomIcon(name) {
    const n = String(name || "").toLowerCase();
    const hit = ROOMS.find(([re]) => re.test(n));
    return hit ? hit[1] : "🏠";
  }

  return { nextUp, schedule, roomIcon };
});
