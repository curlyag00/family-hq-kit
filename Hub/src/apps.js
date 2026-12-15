/*
 * apps.js - the family apps the hub serves. One entry per app.
 *
 *   key      URL path segment (/house/) and the app's data-app accent key
 *   target   where the app listens on this machine (loopback)
 *   private  Alex-only. Enforced here AND by a Cloudflare Access path app.
 *   adults   Alex + Sam only (accesspeople.json). Enforced here; Ledger also checks it on its old hostname.
 *   extended true = also open to the extended family (people.json "extended"); they see NOTHING without it (access.js canSee).
 *            The app itself must know them too (people.js findAny), or it answers 401/403 to them.
 *   today    optional: path of the app's Today feed (/_hub/today). Returns { today, items:[{ id, title,
 *            detail, due:"YYYY-MM-DD", tone:""|"warn"|"bad"|"good", link, done?, actions?:[{ label,
 *            method, path, body, undo?:{ method, path, body } }] }] }. link / action paths are relative
 *            to the app; "{id}" in an undo path is the id the action returned. Same rules as summary.
 *   summary  optional: { path, read(json) -> { stats:[[value,label,tone]], note } }
 *            fetched server-side for the home-page tile. Must be cheap and must
 *            not need the app's own login (private apps have none here).
 *   search   optional: true when the app answers GET /api/search?q= (the hub search box asks it for viewers who may see it; see src/search.js)
 *   nosearch when an app has no search: why, in a few words (test/search-coverage.test.js wants every app to have one or the other, I3 2026-12-11)
 *
 * Keep nav.js (C:\Apps\shared\nav.js) in step when adding an app.
 */
module.exports = [
  {
    key: "house", name: "House", target: "http://127.0.0.1:7801", private: false,
    year: "/api/year",   // "Your 2026" year in review (src/year.js)
    search: true,   // answers GET /api/search?q= for the hub's search box (Hub/src/search.js)
    today: "/api/today",
    blurb: "Upkeep schedule, appliance paperwork, remodel budget.",
    summary: {
      path: "/api/due",
      read: (d) => ({
        stats: [[d.overdue, "overdue", d.overdue ? "bad" : ""], [d.due_soon, "due soon", d.due_soon ? "warn" : ""], [d.unstarted, "not started", ""]],
        note: d.overdue_tasks.length ? `Late: ${d.overdue_tasks.join(", ")}` : d.due_soon_tasks.length ? `Next: ${d.due_soon_tasks[0]}` : "Nothing due in the next two weeks.",
      }),
    },
  },
  {
    key: "chores", name: "Chores", target: "http://127.0.0.1:7802", private: false,
    year: "/api/year",   // "Your 2026" year in review (src/year.js)
    search: true,   // answers GET /api/search?q= for the hub's search box (Hub/src/search.js)
    today: "/api/today",
    blurb: "Paid chores the kids take in turns, with weekly pay.",
    summary: {
      path: "/api/summary",
      read: (d) => ({ stats: [[d.open, "up for grabs", ""], [d.waiting, "to approve", ""]], note: d.open ? "Take a turn, or pass." : "Nothing is up right now." }),
    },
  },
  {
    key: "todo", name: "To-do", target: "http://127.0.0.1:7803", private: false,
    year: "/api/year",   // "Your 2026" year in review (src/year.js)
    search: true,   // answers GET /api/search?q= for the hub's search box (Hub/src/search.js)
    today: "/api/today",
    blurb: "Tasks for each of us, on Today, with a push when one is late.",
    summary: {
      path: "/api/summary",
      read: (d) => ({ stats: [[d.open, "open", ""], [d.overdue, "overdue", d.overdue ? "bad" : ""]], note: d.open ? (d.overdue ? `${d.overdue} overdue across the family` : "Nothing overdue") : "Nothing to do." }),
    },
  },
];
