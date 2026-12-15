// v3.js - Visual polish v3 (2026-12-05): the plain decisions behind To-do's headline card. Pure (UMD), tested in test/v3.test.js.
//   next(tasks, today)        -> the open task that needs you most: overdue (oldest first), else due today (earliest time first; no time last). null: none.
//   soonest(tasks, today)    -> the earliest open task dated after today, or null.
//   todayRing(tasks, today)   -> { done, total, pct }: tasks due today or earlier, against those finished today (the list carries done=today).
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.todoV3 = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const key = (t) => `${t.due_date || "9999-99-99"} ${t.due_time || "99:99"}`;
  function next(tasks, today) {
    const open = (tasks || []).filter((t) => !t.done_at && t.due_date && t.due_date <= today);
    open.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : a.id - b.id));
    return open[0] || null;
  }
  function todayRing(tasks, today) {
    const l = tasks || [];
    const open = l.filter((t) => !t.done_at && t.due_date && t.due_date <= today).length;
    const done = l.filter((t) => t.done_at && !t.skipped).length;
    const total = open + done;
    return { done, total, pct: total ? Math.round((100 * done) / total) : 0 };
  }
  // soonest(tasks, today) -> the earliest open task dated after today (the headline when nothing is due yet), or null.
  function soonest(tasks, today) {
    const l = (tasks || []).filter((t) => !t.done_at && t.due_date && t.due_date > today).sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : a.id - b.id));
    return l[0] || null;
  }
  return { next, todayRing, soonest };
});
