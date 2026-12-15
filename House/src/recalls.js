/*
 * recalls.js - product recalls on the home inventory (2026-10-27, roadmap F.1).
 *
 * A local copy of the CPSC recall list (saferproducts.gov/RestWebServices/Recall, public JSON, no key) is kept in `recalls`: the
 * first sync loads every recall since FIRST_YEAR a year at a time, later ones ask for what was published or revised since the last
 * one. Each active thing is matched against it here, so nothing about the house leaves the box.
 *
 * Matching only suggests. CPSC's own model field is always empty (checked 2026-10-27: 0 of 420 in 2025), so model numbers come from
 * the title and description text. A match needs either
 *   'model': the thing's model number in the recall, plus its brand or what it is, or
 *   'name':  its brand AND what it is (the last real word of its name: "dryer", "dishwasher"), both in the recall's title or
 *            product names (not just among the companies that sold it).
 * A brand alone never matches. Recalls from more than a year before the purchase date are skipped. Someone marks each match
 * "mine" or "not mine" (both undoable) and it never comes back. No push, ever.
 */
const API = "https://www.saferproducts.gov/RestWebServices/Recall";
const FIRST_YEAR = 2010;
const OVERLAP_DAYS = 14;           // later syncs re-ask for this much before the last one (CPSC revises recalls)
const SYNC_HOUR = 4;               // Central: one sync a day from this hour (after the 02:00 snapshot and 02:30 restic)
const UA = "ParkerFamily-House/1.0 (home inventory recall check; one sync a day)";

const day = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(d);
const chicagoHour = (d = new Date()) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "America/Chicago", hour: "2-digit", hourCycle: "h23" }).format(d));
const ymd = (s) => (typeof s === "string" && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null);
const lines = (list, key = "Name") => (Array.isArray(list) ? list.map((x) => String((x && x[key]) || "").replace(/\s+/g, " ").trim()).filter(Boolean).join("\n") : "");
const https = (u) => (typeof u === "string" && /^https:\/\/[^\s"'<>]+$/.test(u) ? u : null);

// One CPSC record -> a `recalls` row.
function toRow(r) {
  if (!r || !Number.isInteger(r.RecallID) || !r.Title) return null;
  const products = (r.Products || []).flatMap((p) => [p.Name, p.Type]).filter(Boolean).join("\n");
  const companies = [r.Manufacturers, r.Importers, r.Distributors, r.Retailers].map((l) => lines(l)).filter(Boolean).join("\n");
  return {
    id: r.RecallID, number: r.RecallNumber || null, recall_date: ymd(r.RecallDate), published: ymd(r.LastPublishDate),
    title: String(r.Title).trim().slice(0, 400), url: https(r.URL), products: products.slice(0, 2000), companies: companies.slice(0, 2000),
    description: String(r.Description || "").slice(0, 6000), remedy: lines(r.Remedies).slice(0, 1500), hazard: lines(r.Hazards).slice(0, 1000),
    image: https(r.Images && r.Images[0] && r.Images[0].URL),
  };
}

// ---------------------------------------------------------------- matching (pure)

// Words that never say what a thing is ("Upstairs thermostat" is a thermostat, "HVAC system" is HVAC).
const STOP = new Set(["the", "and", "for", "with", "system", "unit", "set", "kit", "upstairs", "downstairs", "main", "new", "old",
  "small", "large", "big", "front", "back", "left", "right", "kids", "guest", "master", "primary", "garage", "kitchen", "laundry",
  "living", "bedroom", "bathroom", "outdoor", "indoor", "white", "black", "silver", "stainless", "smart", "electric", "gas", "pro", "plus"]);
const words = (s) => String(s || "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
function stem(w) {
  if (w.endsWith("ies") && w.length > 4) return w.slice(0, -3) + "y";
  if (/(ses|xes|ches|shes)$/.test(w)) return w.slice(0, -2);
  if (w.endsWith("s") && !w.endsWith("ss") && w.length > 3) return w.slice(0, -1);
  return w;
}
// What a thing is: the last word of its name that isn't a place, colour or filler, singular.
function headNoun(name) {
  const ws = words(name).filter((w) => /[a-z]/.test(w) && !STOP.has(w));
  return ws.length ? stem(ws[ws.length - 1]) : null;
}
const normModel = (m) => String(m || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
// A model number worth matching: 4+ characters with a digit, and 6+ when it is digits only ("51000-600").
const usableModel = (m) => m.length >= 4 && /\d/.test(m) && (/[A-Z]/.test(m) || m.length >= 6);
const modelTokens = (text) => new Set(String(text || "").toUpperCase().split(/[\s,;:()"'“”\/]+/).map(normModel).filter((t) => t.length >= 4 && /\d/.test(t)));
// The recall's model equals ours, or one is the other's series prefix (recall "WM3400" covers our "WM3400CW").
function modelHit(model, tokens) {
  for (const t of tokens) {
    if (t === model) return true;
    if (t.length >= 5 && model.startsWith(t) && model.length - t.length <= 4) return true;
    if (model.length >= 5 && t.startsWith(model) && t.length - model.length <= 4) return true;
  }
  return false;
}
function brandRe(brand) {
  const ws = String(brand || "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (!ws.length || ws.join("").length < 2) return null;
  return new RegExp(`(^|[^a-z0-9])${ws.join("[^a-z0-9]+")}($|[^a-z0-9])`);
}

// Recall rows -> what matching needs, worked out once per sync.
function indexRecalls(rows) {
  return rows.map((r) => {
    const about = `${r.title}\n${r.products}`;
    return {
      id: r.id, recall_date: r.recall_date,
      brandText: `${r.title}\n${r.products}\n${r.companies}\n${r.description}`.toLowerCase(),
      // Where CPSC names the maker. The companies / description text also lists everyone who sold or distributed it
      // (Trane resold a GE commercial sensor in 2000-05), which is too loose for a brand + kind-of-thing match.
      brandAbout: about.toLowerCase(),
      nouns: new Set(words(about).map(stem)),
      models: modelTokens(`${r.title}\n${r.products}\n${r.description}`),
    };
  });
}

// One thing against the index -> [{ recall_id, strength, reason }].
function matchItem(item, index) {
  const brand = brandRe(item.brand);
  const model = normModel(item.model);
  const useModel = usableModel(model);
  const noun = headNoun(item.name);
  if (!brand && !useModel) return [];
  const notBefore = item.purchased_on ? addDays(item.purchased_on, -365) : null;
  const out = [];
  for (const r of index) {
    if (notBefore && r.recall_date && r.recall_date < notBefore) continue;
    const b = brand ? brand.test(r.brandText) : false;
    const n = noun ? r.nouns.has(noun) : false;
    if (useModel && (b || n) && modelHit(model, r.models)) {
      out.push({ recall_id: r.id, strength: "model", reason: `Model ${item.model} is named in this recall` });
    } else if (b && n && brand.test(r.brandAbout)) {
      out.push({ recall_id: r.id, strength: "name", reason: `Same brand (${item.brand}) and it is about ${noun}s` });
    }
  }
  return out;
}

function addDays(iso, n) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- database

let cache = null; // { key, index }
function index(db) {
  const key = db.prepare("SELECT COUNT(*) || ':' || COALESCE(MAX(fetched_at), '') FROM recalls").pluck().get();
  if (!cache || cache.key !== key) cache = { key, index: indexRecalls(db.prepare("SELECT * FROM recalls").all()) };
  return cache.index;
}

/*
 * Match every active thing (or one) again. New matches are added as pending; a pending match that no longer fits (the thing
 * was edited or retired) goes away; anything someone already decided is left alone.
 */
function matchAll(db, itemId = null) {
  const idx = index(db);
  const items = db.prepare(`SELECT id, name, brand, model, purchased_on FROM items WHERE retired_on IS NULL${itemId ? " AND id = ?" : ""}`).all(...(itemId ? [itemId] : []));
  const add = db.prepare("INSERT OR IGNORE INTO recall_matches (item_id, recall_id, strength, reason) VALUES (?, ?, ?, ?)");
  const pending = db.prepare("SELECT id, recall_id FROM recall_matches WHERE item_id = ? AND state = 'pending'");
  const drop = db.prepare("DELETE FROM recall_matches WHERE id = ?");
  let added = 0;
  db.transaction(() => {
    for (const it of items) {
      const found = matchItem(it, idx);
      const keep = new Set(found.map((f) => f.recall_id));
      for (const p of pending.all(it.id)) if (!keep.has(p.recall_id)) drop.run(p.id);
      for (const f of found) added += add.run(it.id, f.recall_id, f.strength, f.reason).changes;
    }
    // Retired or deleted things: their undecided matches go too (deleted ones cascade).
    if (!itemId) db.prepare("DELETE FROM recall_matches WHERE state = 'pending' AND item_id IN (SELECT id FROM items WHERE retired_on IS NOT NULL)").run();
  })();
  return added;
}

const upsert = (db) => db.prepare(`INSERT INTO recalls (id, number, recall_date, published, title, url, products, companies, description, remedy, hazard, image, fetched_at)
  VALUES (@id, @number, @recall_date, @published, @title, @url, @products, @companies, @description, @remedy, @hazard, @image, datetime('now'))
  ON CONFLICT(id) DO UPDATE SET number=excluded.number, recall_date=excluded.recall_date, published=excluded.published, title=excluded.title,
    url=excluded.url, products=excluded.products, companies=excluded.companies, description=excluded.description, remedy=excluded.remedy,
    hazard=excluded.hazard, image=excluded.image, fetched_at=excluded.fetched_at`);

async function getJson(url, fetchFn) {
  const r = await fetchFn(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(120000) });
  if (!r.ok) throw new Error(`CPSC answered ${r.status}`);
  const data = await r.json();
  if (!Array.isArray(data)) throw new Error("CPSC answer was not a list");
  return data;
}

/*
 * Bring the copy up to date, then match. First run: one request per year since FIRST_YEAR (~420 recalls, ~1.3 MB a year).
 * Afterwards: everything published or revised since the last good sync, minus OVERLAP_DAYS.
 */
async function sync(db, { fetchFn = fetch, now = new Date() } = {}) {
  db.prepare("UPDATE recall_sync SET last_try = datetime('now') WHERE id = 1").run();
  try {
    const put = upsert(db);
    const save = db.transaction((list) => { let n = 0; for (const r of list) { const row = toRow(r); if (row) { put.run(row); n++; } } return n; });
    const state = db.prepare("SELECT last_ok FROM recall_sync WHERE id = 1").get();
    const have = db.prepare("SELECT COUNT(*) FROM recalls").pluck().get();
    let saved = 0;
    if (!have || !state.last_ok) {
      for (let y = FIRST_YEAR; y <= Number(day(now).slice(0, 4)); y++) {
        saved += save(await getJson(`${API}?format=json&RecallDateStart=${y}-01-01&RecallDateEnd=${y}-12-31`, fetchFn));
      }
    } else {
      const since = addDays(state.last_ok.slice(0, 10), -OVERLAP_DAYS);
      saved += save(await getJson(`${API}?format=json&LastPublishDateStart=${since}`, fetchFn));
    }
    const added = matchAll(db);
    db.prepare("UPDATE recall_sync SET last_ok = datetime('now'), error = NULL WHERE id = 1").run();
    return { saved, added };
  } catch (e) {
    db.prepare("UPDATE recall_sync SET error = ? WHERE id = 1").run(String(e.message || e).slice(0, 300));
    throw e;
  }
}

// Once a Chicago day from SYNC_HOUR, checked every 30 minutes; also soon after a start if the last good sync is over a day old.
function schedule(db) {
  // Match again at every start, so a change to the matching rules applies without waiting for the next sync.
  try { matchAll(db); } catch (e) { console.error("recall match failed:", e.message || e); }
  let busy = false;
  const tick = async () => {
    if (busy) return;
    const s = db.prepare("SELECT last_ok, last_try FROM recall_sync WHERE id = 1").get();
    const okToday = s.last_ok && day(new Date(`${s.last_ok.replace(" ", "T")}Z`)) === day();
    const triedRecently = s.last_try && Date.now() - Date.parse(`${s.last_try.replace(" ", "T")}Z`) < 3 * 3600 * 1000;
    const stale = !s.last_ok || Date.now() - Date.parse(`${s.last_ok.replace(" ", "T")}Z`) > 26 * 3600 * 1000;
    if (okToday || triedRecently || (chicagoHour() < SYNC_HOUR && !stale)) return;
    busy = true;
    try { const r = await sync(db); console.log(`recalls: ${r.saved} saved, ${r.added} new matches`); }
    catch (e) { console.error("recall sync failed:", e.message || e); }
    finally { busy = false; }
  };
  setInterval(tick, 30 * 60 * 1000).unref();
  setTimeout(tick, 2 * 60 * 1000).unref();
}

// ---------------------------------------------------------------- what the pages read

const MATCH_SQL = `SELECT m.id, m.item_id, m.recall_id, m.strength, m.reason, m.state, m.found_at, m.decided_at, m.decided_by,
    i.name AS item_name, i.brand, i.model, i.room,
    r.title, r.url, r.recall_date, r.remedy, r.hazard, r.image
  FROM recall_matches m JOIN items i ON i.id = m.item_id JOIN recalls r ON r.id = m.recall_id`;
const ORDER = "ORDER BY m.strength = 'model' DESC, r.recall_date DESC, m.id";

const pending = (db) => db.prepare(`${MATCH_SQL} WHERE m.state = 'pending' AND i.retired_on IS NULL ${ORDER}`).all();
const forItem = (db, itemId) => db.prepare(`${MATCH_SQL} WHERE m.item_id = ? AND m.state IN ('pending','mine') ${ORDER}`).all(itemId);
function overview(db) {
  const s = db.prepare("SELECT last_ok, last_try, error FROM recall_sync WHERE id = 1").get();
  return {
    pending: pending(db),
    mine: db.prepare(`${MATCH_SQL} WHERE m.state = 'mine' AND i.retired_on IS NULL ${ORDER}`).all(),
    not_mine: db.prepare("SELECT COUNT(*) FROM recall_matches WHERE state = 'not_mine'").pluck().get(),
    status: {
      ...s,
      recalls: db.prepare("SELECT COUNT(*) FROM recalls").pluck().get(),
      newest: db.prepare("SELECT MAX(recall_date) FROM recalls").pluck().get(),
      // A thing can only match with a brand or a usable model number.
      checked: db.prepare("SELECT name, brand, model FROM items WHERE retired_on IS NULL").all().filter((i) => brandRe(i.brand) || usableModel(normModel(i.model))).length,
      items: db.prepare("SELECT COUNT(*) FROM items WHERE retired_on IS NULL").pluck().get(),
    },
  };
}

// mine / not_mine / back to pending. -> { ok } or { status, error }
function decide(db, id, state, by) {
  const m = db.prepare("SELECT id, state FROM recall_matches WHERE id = ?").get(id);
  if (!m) return { status: 404, error: "not found" };
  if (state === "pending") db.prepare("UPDATE recall_matches SET state = 'pending', decided_at = NULL, decided_by = NULL WHERE id = ?").run(id);
  else db.prepare("UPDATE recall_matches SET state = ?, decided_at = datetime('now'), decided_by = ? WHERE id = ?").run(state, by || null, id);
  return { ok: true, was: m.state };
}

module.exports = { sync, schedule, matchAll, overview, pending, forItem, decide, toRow, matchItem, indexRecalls, headNoun, normModel, stem };
