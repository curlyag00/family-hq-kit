/*
 * walks.js - warranty walks (2026-12-11, overnight queue "House: a warranty walk before every warranty ends"). Tested in test/walks.test.js.
 *
 * 60 days before a thing's warranty ends, House adds a task "Warranty walk: <things>" with a checklist that tries every feature while repairs
 * are still free. Things whose warranties end in the same week (Monday to Sunday) share one walk. Rules (each tested):
 *   - once per thing per warranty end date (a done walk is not made again; a new, later end date, e.g. an extended warranty, gets a new walk);
 *   - a retired thing, or one with no warranty date, gets none; a thing whose warranty has ended leaves an open walk;
 *   - changing the warranty date of a thing in a walk that is not done moves it (to that week's walk, or out until 60 days before the new date);
 *     a done walk is never changed.
 * sync() is cheap and is called before every read of walks (Today, the walk page) and after a thing is saved.
 *
 * The checklist: the night paperwork look-up drafts one per thing (once; feature_checklist), people can edit it (then checklist_edited = 1 and the
 * look-up never touches it again). Until there is one, starter() gives a short list by kind of appliance, marked as a starter.
 */
const sched = require("./schedule");

const LEAD_DAYS = 60;   // the walk appears this many days before a warranty ends
const DUE_BEFORE = 14;  // and is due this many days before the earliest end in it, leaving two weeks to book a free repair
const MAX_LINES = 15;

const dow = (iso) => (new Date(iso + "T12:00:00Z").getUTCDay() + 6) % 7;   // 0 = Monday
const monday = (iso) => sched.addDays(iso, -dow(iso));

function sync(db, today = sched.today()) {
  db.transaction(() => {
    // 1. Things in open walks that were retired, re-dated or whose warranty has ended leave the walk.
    const open = db.prepare(`SELECT wi.walk_id, wi.item_id, wi.warranty_until, i.warranty_until AS now_until, i.retired_on
      FROM warranty_walk_items wi JOIN warranty_walks w ON w.id = wi.walk_id AND w.done_on IS NULL JOIN items i ON i.id = wi.item_id`).all();
    const drop = db.prepare("DELETE FROM warranty_walk_items WHERE walk_id = ? AND item_id = ?");
    for (const r of open) if (r.retired_on || r.now_until !== r.warranty_until || r.warranty_until < today) drop.run(r.walk_id, r.item_id);
    // 2. Things whose warranty ends within LEAD_DAYS join that week's open walk (made if needed), once per end date.
    const due = db.prepare(`SELECT id, warranty_until FROM items WHERE retired_on IS NULL AND warranty_until IS NOT NULL
      AND warranty_until >= ? AND warranty_until <= ? ORDER BY warranty_until, id`).all(today, sched.addDays(today, LEAD_DAYS));
    const had = db.prepare("SELECT 1 FROM warranty_walk_items WHERE item_id = ? AND warranty_until = ?");
    const openWeek = db.prepare("SELECT id FROM warranty_walks WHERE week = ? AND done_on IS NULL ORDER BY id LIMIT 1");
    const addWalk = db.prepare("INSERT INTO warranty_walks (week, due_on) VALUES (?, ?)");
    const addItem = db.prepare("INSERT INTO warranty_walk_items (walk_id, item_id, warranty_until) VALUES (?, ?, ?)");
    for (const it of due) {
      if (had.get(it.id, it.warranty_until)) continue;
      const wk = monday(it.warranty_until);
      const w = openWeek.get(wk);
      const walkId = w ? w.id : Number(addWalk.run(wk, sched.addDays(it.warranty_until, -DUE_BEFORE)).lastInsertRowid);
      addItem.run(walkId, it.id, it.warranty_until);
    }
    // 3. Open walks: due DUE_BEFORE days before their earliest end date; an empty one is removed.
    db.prepare("DELETE FROM warranty_walks WHERE done_on IS NULL AND NOT EXISTS (SELECT 1 FROM warranty_walk_items wi WHERE wi.walk_id = warranty_walks.id)").run();
    for (const w of db.prepare("SELECT w.id, MIN(wi.warranty_until) AS first FROM warranty_walks w JOIN warranty_walk_items wi ON wi.walk_id = w.id WHERE w.done_on IS NULL GROUP BY w.id").all()) {
      db.prepare("UPDATE warranty_walks SET due_on = ? WHERE id = ?").run(sched.addDays(w.first, -DUE_BEFORE), w.id);
    }
  })();
}

// A starter checklist by kind of appliance (first match wins, so "Range hood" is a hood and "Dishwasher" is not a washer), until the night look-up drafts one for the exact model (or someone writes their own).
const STARTERS = [
  [/microwave/i, ["Heat a cup of water on high", "Try each preset and the defrost", "Check the turntable, the light and the vent fan"]],
  [/hood|vent/i, ["Run the fan at every speed", "Turn on every light and each brightness", "Check the auto-off or delay timer", "Listen for rattles at high speed"]],
  [/cooktop|range top|induction|stove/i, ["Turn on every cooking zone, one at a time, including the flex or bridge zone", "Try each power level and the boost on one zone", "Check the controls, the lock and the timer", "Look for error codes or warning lights"]],
  [/dishwasher/i, ["Run each wash cycle at least once (normal, heavy, quick, rinse)", "Try each option: sanitize, heated dry, extra dry", "Check the dishes come out dry", "Check the detergent and rinse-aid doors open", "Look under the door and the sink for leaks"]],
  [/fridge|refrigerator|freezer/i, ["Check both temperatures (fridge 37 °F, freezer 0 °F)", "Fill the ice maker bin and check it keeps making ice", "Run the water and ice dispenser (cubed and crushed)", "Check every light, the door alarm and the drawers' settings", "Look for frost build-up or water under the drawers"]],
  [/wall oven|oven|range/i, ["Bake at 350 °F and check it reaches temperature", "Run convection bake and convection roast", "Try the broiler", "Run a self-clean or steam-clean cycle", "Check the oven light, the timer and the door seal"]],
  [/washer|washing/i, ["Run each wash cycle once", "Try every spin speed and the steam option", "Check it drains fully and look for leaks"]],
  [/dryer/i, ["Run each dry cycle", "Check it gets hot and the moisture sensor stops it", "Try steam or wrinkle care"]],
];
const GENERAL = ["Turn it on and try every mode and setting", "Check every light, button and display", "Listen for odd noises and look for leaks", "Note anything wrong and call it in while the warranty covers it"];

function starter(item) {
  const name = `${item.name || ""} ${item.category || ""}`;
  for (const [re, steps] of STARTERS) if (re.test(name)) return steps;
  return GENERAL;
}

// The steps for a thing: its own checklist, else the starter (with source so the page can say which).
function stepsFor(item) {
  const own = String(item.feature_checklist || "").split("\n").map((s) => s.trim()).filter(Boolean);
  return own.length ? { steps: own, source: item.checklist_edited ? "yours" : "drafted" } : { steps: starter(item), source: "starter" };
}

// A checklist from the look-up or a person: lines (array or text) -> text with one step per line, or null. Plain short text only, no links.
function cleanChecklist(raw) {
  const lines = (Array.isArray(raw) ? raw : String(raw ?? "").split("\n"))
    .map((s) => String(s ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").replace(/\s+/g, " ").trim().slice(0, 140))
    .filter((s) => s.length >= 3 && !/https?:|www\./i.test(s));
  const out = [...new Set(lines)].slice(0, MAX_LINES);
  return out.length ? out.join("\n") : null;
}

function list(db, today = sched.today()) {
  sync(db, today);
  const walks = db.prepare(`SELECT * FROM warranty_walks WHERE done_on IS NULL OR done_on >= ? ORDER BY done_on IS NOT NULL, due_on, id`).all(sched.addDays(today, -60));
  const items = db.prepare(`SELECT wi.walk_id, wi.warranty_until, i.id, i.name, i.category, i.brand, i.model, i.room, i.feature_checklist, i.checklist_edited, i.manual_url
    FROM warranty_walk_items wi JOIN items i ON i.id = wi.item_id ORDER BY wi.warranty_until, i.name`).all();
  return walks.map((w) => {
    const its = items.filter((i) => i.walk_id === w.id).map((i) => ({ id: i.id, name: i.name, brand: i.brand, model: i.model, room: i.room, manual_url: i.manual_url,
      warranty_until: i.warranty_until, days_left: sched.daysBetween(today, i.warranty_until), ...stepsFor(i) }));
    return { ...w, title: title(its), items: its, days_to_due: sched.daysBetween(today, w.due_on) };
  });
}

function title(items) {
  const names = items.map((i) => i.name);
  return `Warranty walk: ${names.length <= 3 ? names.join(", ").replace(/, ([^,]*)$/, " and $1") : `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`}`;
}

function done(db, id, by, on = sched.today()) {
  if (!db.prepare("SELECT 1 FROM warranty_walks WHERE id = ?").get(id)) return { status: 404, error: "No such walk." };
  const n = db.prepare("UPDATE warranty_walks SET done_on = ?, done_by = ? WHERE id = ? AND done_on IS NULL").run(on, by || null, id).changes;
  return n ? { ok: true } : { status: 409, error: "That walk is already done." };
}
function undone(db, id) {
  const n = db.prepare("UPDATE warranty_walks SET done_on = NULL, done_by = NULL WHERE id = ? AND done_on IS NOT NULL").run(id).changes;
  return n ? { ok: true } : { status: 409, error: "That walk is not marked done." };
}

module.exports = { sync, list, done, undone, starter, stepsFor, cleanChecklist, title, monday, LEAD_DAYS, DUE_BEFORE };
