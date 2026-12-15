/*
 * lifespan.js - expected life and replacement forecast (HS2-3, 2026-11-12).
 * USUAL is the typical service life by kind of thing (US industry averages: NAHB / InterNACHI life-expectancy tables, Consumer Reports);
 * it is a starting point for Alex to review, and a thing's own `life_years` (Edit sheet) always wins. The first pattern that matches
 * the thing's name (then its category) is used. Pure: no database here.
 */
const USUAL = [
  [/water heater.*tankless|tankless/i, 20], [/water heater/i, 11], [/water softener/i, 15],
  [/heat pump/i, 15], [/furnace/i, 18], [/condenser|air condition|a\/c|\bac\b/i, 15], [/hvac/i, 16], [/thermostat/i, 10],
  [/refrigerator|fridge|freezer/i, 13], [/dishwasher/i, 10], [/range hood|vent hood/i, 14], [/range|oven|cooktop|stove/i, 15], [/microwave/i, 9],
  [/disposal/i, 12], [/washer/i, 11], [/dryer/i, 13], [/robot vacuum|vacuum/i, 5],
  [/smoke|co alarm|carbon monoxide/i, 10], [/garage door opener/i, 12], [/roof/i, 25], [/pool pump/i, 9], [/sump pump/i, 10],
  [/television|\btv\b/i, 8], [/router|wi-?fi|mesh/i, 5], [/sprinkler controller|irrigation/i, 10], [/mower/i, 10], [/grill/i, 8],
];
function usual(item) {
  for (const [re, years] of USUAL) if (re.test(item.name || "")) return years;
  for (const [re, years] of USUAL) if (re.test(item.category || "")) return years;
  return null;
}
const yearOf = (iso) => (/^\d{4}/.test(iso || "") ? Number(iso.slice(0, 4)) : null);

// One thing: { life_years, life_source: 'own'|'usual'|null, replace_year, years_left, cost, cost_source }
function of(item, todayIso) {
  const own = Math.round(Number(item.life_years)) > 0 ? Math.round(Number(item.life_years)) : null;
  const life = own || usual(item);
  const bought = yearOf(item.purchased_on);
  const qty = item.qty > 0 ? item.qty : 1;
  const cost = item.replacement_cost != null ? item.replacement_cost * qty : item.price != null ? item.price * qty : null;
  const replace_year = life && bought ? bought + life : null;
  return {
    life_years: life, life_source: own ? "own" : life ? "usual" : null,
    replace_year, years_left: replace_year != null ? replace_year - yearOf(todayIso) : null,
    cost, cost_source: item.replacement_cost != null ? "replacement" : item.price != null ? "price" : null,
  };
}

// Every active thing: the next `horizon` years of expected replacements, the yearly amount to set aside, and what is missing.
function forecast(items, todayIso, horizon = 10) {
  const now = yearOf(todayIso);
  const rows = items.filter((i) => !i.retired_on).map((i) => ({ id: i.id, name: i.name, room: i.room, ...of(i, todayIso) }));
  const years = [];
  for (let y = now; y < now + horizon; y++) years.push({ year: y, total: 0, items: [] });
  for (const r of rows) {
    if (r.replace_year == null) continue;
    const y = years.find((x) => x.year === Math.max(r.replace_year, now));   // overdue counts in this year
    if (y) { y.items.push({ id: r.id, name: r.name, cost: r.cost, overdue: r.replace_year < now }); y.total += r.cost || 0; }
  }
  // Set aside each year: cost / expected life, for every thing with both (whether or not its purchase year is known).
  const fund = rows.filter((r) => r.life_years && r.cost).reduce((n, r) => n + r.cost / r.life_years, 0);
  return {
    years: years.map((y) => ({ ...y, total: Math.round(y.total) })),
    fund_per_year: Math.round(fund),
    things: rows,
    missing: {
      purchase_date: rows.filter((r) => r.life_years && r.replace_year == null).map((r) => ({ id: r.id, name: r.name })),
      cost: rows.filter((r) => r.cost == null).map((r) => ({ id: r.id, name: r.name })),
      life: rows.filter((r) => !r.life_years).map((r) => ({ id: r.id, name: r.name })),
    },
  };
}

module.exports = { of, forecast, usual, USUAL };
