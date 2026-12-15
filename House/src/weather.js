/*
 * weather.js - HS-5 (2026-11-05): freeze and heavy-rain warnings for the house from api.weather.gov (US National Weather Service; free, no key).
 * Since INT-5 (2026-11-05) the logic lives in family-core\weather.js (shared with the other apps); this file keeps the names the server and the
 * tests already use. Read-only and best effort: the server keeps the last good answer in memory and refreshes it in the background every
 * 30 minutes, so a Today request never waits on the network and an NWS outage just means no suggestion. Nothing here changes a task or a
 * due date: the server turns what this returns into Today SUGGESTIONS only.
 *
 * NWS asks for an identifying User-Agent; ours names the app and the family site, not a person.
 */
const W = require("../../family-core/weather");

const UA = "ParkerFamilyHouse/1.0 (home upkeep reminders; apps.family.example)";
const { FREEZE_F, HOURS, RAIN_POP } = W;
const analyse = W.analyseWindow;
const createWeather = (opts = {}) => W.createForecastWatch({ ua: UA, ...opts });

module.exports = { createWeather, analyse, UA, FREEZE_F, HOURS, RAIN_POP };
