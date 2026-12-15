/*
 * sky.js - "The sky at five" (dream 2026-12-10-r3-02): one line before each Camp Gladiator morning, for Ride (Alex) and Run (Sam).
 *
 *   "Tomorrow at 5: 34 F, the space station crosses low in the NW at 5:41, Venus is the bright one in the east."
 *
 * Shown from 18:00 the evening before a CG day until 06:00 on it. Parts:
 *   - temperature at 05:00 at the house (Open-Meteo hourly; a failure drops the temperature, never the line);
 *   - at most TWO sky items, in this order of interest: a visible space station pass 04:45-06:15 (orbit from CelesTrak, fetched at most once
 *     a day; a failure drops the pass), a meteor shower within a day of its peak, the brightest planet up at 05:00, the moon.
 *
 * Everything astronomical is hand-written here (family-core has no dependencies of its own):
 *   - Sun, Moon and planets: Paul Schlyter's "How to compute planetary positions" (orbital elements + the main lunar and Jupiter/Saturn
 *     perturbations; about 1-2 arc-minutes for the planets, a few for the Moon: far finer than "in the east" needs).
 *   - Space station: the TLE's mean elements propagated with the J2 secular drift of the node, perigee and mean anomaly plus the TLE's
 *     n-dot term (the secular part of SGP4, without its short-period terms). Checked against satellite.js (full SGP4) for the test
 *     fixture: within seconds on the time of the highest point. Good for the day after the orbit was published, which is all it is used for.
 *   "Visible" = the sun at least 6 degrees below the horizon, the station in sunlight (cylindrical Earth shadow) and at least 10 degrees up.
 *
 *   const sky = require("../../family-core/sky").create({ fetchImpl, now, home })
 *   await sky.line({ cgDays: [0, 1, 3] })   // Mon = 0 -> null outside the window, else { date, lead, text, temp_f, items: [...] }
 *
 * Pure parts are exported for tests: issPasses, planets, moon, sunAt, showerNear, compose, windowFor, parseTle.
 * env SKY_FETCH=off: never touch the network (tests, smoke); the line is then built from the sky maths alone. SKY_NOW pins the clock (tests).
 */
const T = require("./time");

const RAD = Math.PI / 180, DEG = 180 / Math.PI;
const rev = (x) => ((x % 360) + 360) % 360;
const sind = (x) => Math.sin(x * RAD), cosd = (x) => Math.cos(x * RAD);
const atan2d = (y, x) => Math.atan2(y, x) * DEG;

// ------------------------------------------------------------------ time helpers
// Minutes east of UTC that `tz` keeps at the instant `ms`.
function tzOffsetMin(ms, tz = T.TZ) {
  const o = {};
  for (const p of new Intl.DateTimeFormat("en-CA", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(ms))) o[p.type] = p.value;
  return Math.round((Date.UTC(+o.year, +o.month - 1, +o.day, +o.hour, +o.minute, +o.second) - ms) / 60000);
}
// The UTC instant of a local wall time (date YYYY-MM-DD, hh:mm) in `tz`.
function localMs(date, hh, mm = 0, tz = T.TZ) {
  const guess = Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), hh, mm);
  let ms = guess - tzOffsetMin(guess, tz) * 60000;
  ms = guess - tzOffsetMin(ms, tz) * 60000;
  return ms;
}
const clock = (ms, tz = T.TZ) => {
  const o = {};
  for (const p of new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit", hourCycle: "h12" }).formatToParts(new Date(ms))) o[p.type] = p.value;
  return `${o.hour}:${o.minute}`;
};

const jdOf = (ms) => ms / 86400000 + 2440587.5;
// Schlyter's day number: days since 2000 Jan 0.0 UT.
const dayNum = (ms) => jdOf(ms) - 2451543.5;
// Greenwich mean sidereal time, degrees.
const gmst = (ms) => { const d = jdOf(ms) - 2451545.0; const t = d / 36525; return rev(280.46061837 + 360.98564736629 * d + 0.000387933 * t * t); };

// ------------------------------------------------------------------ coordinates
function eclToEq(lon, lat, ecl) {
  const x = cosd(lon) * cosd(lat), y = sind(lon) * cosd(lat), z = sind(lat);
  const ye = y * cosd(ecl) - z * sind(ecl), ze = y * sind(ecl) + z * cosd(ecl);
  return { ra: rev(atan2d(ye, x)), dec: atan2d(ze, Math.hypot(x, ye)) };
}
function altAz(ra, dec, ms, lat, lng) {
  const h = rev(gmst(ms) + lng - ra);
  const alt = Math.asin(sind(lat) * sind(dec) + cosd(lat) * cosd(dec) * cosd(h)) * DEG;
  const az = rev(atan2d(-cosd(dec) * sind(h), sind(dec) * cosd(lat) - cosd(dec) * sind(lat) * cosd(h)));
  return { alt, az };
}
const COMPASS8 = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const WORDS8 = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"];
const point8 = (az) => Math.round(rev(az) / 45) % 8;

// ------------------------------------------------------------------ Sun, planets, Moon (Schlyter)
function kepler(M, e) {
  let E = M + e * DEG * sind(M) * (1 + e * cosd(M));
  for (let k = 0; k < 8; k++) E = E - (E - e * DEG * sind(E) - M) / (1 - e * cosd(E));
  return E;
}
function sunEcl(d) {
  const w = 282.9404 + 4.70935e-5 * d, e = 0.016709 - 1.151e-9 * d, M = rev(356.047 + 0.9856002585 * d);
  const E = kepler(M, e);
  const xv = cosd(E) - e, yv = Math.sqrt(1 - e * e) * sind(E);
  const r = Math.hypot(xv, yv), lon = rev(atan2d(yv, xv) + w);
  return { lon, r, M, w, x: r * cosd(lon), y: r * sind(lon) };
}
const obliquity = (d) => 23.4393 - 3.563e-7 * d;

function sunAt(ms, lat, lng) {
  const d = dayNum(ms), s = sunEcl(d);
  const eq = eclToEq(s.lon, 0, obliquity(d));
  return { ...altAz(eq.ra, eq.dec, ms, lat, lng), ...eq, lon: s.lon, r: s.r };
}

const ELEMENTS = {
  Mercury: (d) => ({ N: 48.3313 + 3.24587e-5 * d, i: 7.0047 + 5e-8 * d, w: 29.1241 + 1.01444e-5 * d, a: 0.387098, e: 0.205635 + 5.59e-10 * d, M: 168.6562 + 4.0923344368 * d }),
  Venus: (d) => ({ N: 76.6799 + 2.4659e-5 * d, i: 3.3946 + 2.75e-8 * d, w: 54.891 + 1.38374e-5 * d, a: 0.72333, e: 0.006773 - 1.302e-9 * d, M: 48.0052 + 1.6021302244 * d }),
  Mars: (d) => ({ N: 49.5574 + 2.11081e-5 * d, i: 1.8497 - 1.78e-8 * d, w: 286.5016 + 2.92961e-5 * d, a: 1.523688, e: 0.093405 + 2.516e-9 * d, M: 18.6021 + 0.5240207766 * d }),
  Jupiter: (d) => ({ N: 100.4542 + 2.76854e-5 * d, i: 1.303 - 1.557e-7 * d, w: 273.8777 + 1.64505e-5 * d, a: 5.20256, e: 0.048498 + 4.469e-9 * d, M: 19.895 + 0.0830853001 * d }),
  Saturn: (d) => ({ N: 113.6634 + 2.3898e-5 * d, i: 2.4886 - 1.081e-7 * d, w: 339.3939 + 2.97661e-5 * d, a: 9.55475, e: 0.055546 - 9.499e-9 * d, M: 316.967 + 0.0334442282 * d }),
};
// Apparent magnitude: Schlyter's formulas (r = sun distance, R = earth distance, fv = phase angle in degrees). Saturn without its rings.
const MAG = {
  Mercury: (r, R, fv) => -0.36 + 5 * Math.log10(r * R) + 0.027 * fv + 2.2e-13 * fv ** 6,
  Venus: (r, R, fv) => -4.34 + 5 * Math.log10(r * R) + 0.013 * fv + 4.2e-7 * fv ** 3,
  Mars: (r, R, fv) => -1.51 + 5 * Math.log10(r * R) + 0.016 * fv,
  Jupiter: (r, R, fv) => -9.25 + 5 * Math.log10(r * R) + 0.014 * fv,
  Saturn: (r, R, fv) => -9.0 + 5 * Math.log10(r * R) + 0.044 * fv,
};

function planetEcl(name, d) {
  const el = ELEMENTS[name](d);
  const M = rev(el.M), E = kepler(M, el.e);
  const xv = el.a * (cosd(E) - el.e), yv = el.a * Math.sqrt(1 - el.e * el.e) * sind(E);
  const v = atan2d(yv, xv), r = Math.hypot(xv, yv);
  const xh = r * (cosd(el.N) * cosd(v + el.w) - sind(el.N) * sind(v + el.w) * cosd(el.i));
  const yh = r * (sind(el.N) * cosd(v + el.w) + cosd(el.N) * sind(v + el.w) * cosd(el.i));
  const zh = r * sind(v + el.w) * sind(el.i);
  let lon = atan2d(yh, xh), lat = atan2d(zh, Math.hypot(xh, yh));
  if (name === "Jupiter" || name === "Saturn") {
    const Mj = rev(ELEMENTS.Jupiter(d).M), Ms = rev(ELEMENTS.Saturn(d).M);
    if (name === "Jupiter") lon += -0.332 * sind(2 * Mj - 5 * Ms - 67.6) - 0.056 * sind(2 * Mj - 2 * Ms + 21) + 0.042 * sind(3 * Mj - 5 * Ms + 21) - 0.036 * sind(Mj - 2 * Ms) + 0.022 * cosd(Mj - Ms) + 0.023 * sind(2 * Mj - 3 * Ms + 52) - 0.016 * sind(Mj - 5 * Ms - 69);
    else {
      lon += 0.812 * sind(2 * Mj - 5 * Ms - 67.6) - 0.229 * cosd(2 * Mj - 4 * Ms - 2) + 0.119 * sind(Mj - 2 * Ms - 3) + 0.046 * sind(2 * Mj - 6 * Ms - 69) + 0.014 * sind(Mj - 3 * Ms + 32);
      lat += -0.02 * cosd(2 * Mj - 4 * Ms - 2) + 0.018 * sind(2 * Mj - 6 * Ms - 49);
    }
  }
  return { x: r * cosd(lat) * cosd(lon), y: r * cosd(lat) * sind(lon), z: r * sind(lat), r };
}

// The five bright planets at `ms` seen from (lat, lng): [{ name, alt, az, mag }], brightest first.
function planets(ms, lat, lng) {
  const d = dayNum(ms), s = sunEcl(d), ecl = obliquity(d);
  return Object.keys(ELEMENTS).map((name) => {
    const h = planetEcl(name, d);
    const xg = h.x + s.x, yg = h.y + s.y, zg = h.z;
    const R = Math.hypot(xg, yg, zg);
    const lon = atan2d(yg, xg), latE = atan2d(zg, Math.hypot(xg, yg));
    const eq = eclToEq(lon, latE, ecl);
    const fv = Math.acos(Math.max(-1, Math.min(1, (h.r * h.r + R * R - s.r * s.r) / (2 * h.r * R)))) * DEG;
    return { name, ...altAz(eq.ra, eq.dec, ms, lat, lng), mag: Math.round(MAG[name](h.r, R, fv) * 10) / 10 };
  }).sort((a, b) => a.mag - b.mag);
}

// The Moon at `ms`: { alt, az, fraction (0-1 lit), waxing }. Topocentric altitude (parallax taken off).
function moon(ms, lat, lng) {
  const d = dayNum(ms), s = sunEcl(d);
  const N = rev(125.1228 - 0.0529538083 * d), i = 5.1454, w = rev(318.0634 + 0.1643573223 * d), a = 60.2666, e = 0.0549, M = rev(115.3654 + 13.0649929509 * d);
  const E = kepler(M, e);
  const xv = a * (cosd(E) - e), yv = a * Math.sqrt(1 - e * e) * sind(E);
  const v = atan2d(yv, xv), r = Math.hypot(xv, yv);
  const xh = r * (cosd(N) * cosd(v + w) - sind(N) * sind(v + w) * cosd(i));
  const yh = r * (sind(N) * cosd(v + w) + cosd(N) * sind(v + w) * cosd(i));
  const zh = r * sind(v + w) * sind(i);
  let lon = atan2d(yh, xh), latM = atan2d(zh, Math.hypot(xh, yh));
  const Ms = s.M, Ls = rev(s.M + s.w), Lm = rev(M + w + N), D = Lm - Ls, F = Lm - N;
  lon += -1.274 * sind(M - 2 * D) + 0.658 * sind(2 * D) - 0.186 * sind(Ms) - 0.059 * sind(2 * M - 2 * D) - 0.057 * sind(M - 2 * D + Ms)
    + 0.053 * sind(M + 2 * D) + 0.046 * sind(2 * D - Ms) + 0.041 * sind(M - Ms) - 0.035 * sind(D) - 0.031 * sind(M + Ms) - 0.015 * sind(2 * F - 2 * D) + 0.011 * sind(M - 4 * D);
  latM += -0.173 * sind(F - 2 * D) - 0.055 * sind(M - F - 2 * D) - 0.046 * sind(M + F - 2 * D) + 0.033 * sind(F + 2 * D) + 0.017 * sind(2 * M + F);
  const eq = eclToEq(rev(lon), latM, obliquity(d));
  const p = altAz(eq.ra, eq.dec, ms, lat, lng);
  const alt = p.alt - Math.asin(1 / r) * DEG * cosd(p.alt);
  const elong = Math.acos(cosd(rev(lon) - s.lon) * cosd(latM)) * DEG;
  return { alt, az: p.az, fraction: Math.round(((1 - cosd(elong)) / 2) * 100) / 100, waxing: rev(rev(lon) - s.lon) < 180 };
}

// ------------------------------------------------------------------ space station (TLE + J2 secular drift)
const MU = 398600.4418, RE = 6378.137, J2 = 0.00108262998905, F_WGS = 1 / 298.257223563;

function parseTle(text) {
  const lines = String(text || "").split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
  const l1 = lines.find((l) => l.startsWith("1 ")), l2 = lines.find((l) => l.startsWith("2 "));
  if (!l1 || !l2 || l1.length < 63 || l2.length < 63) return null;
  const yy = +l1.slice(18, 20), doy = +l1.slice(20, 32);
  const year = yy < 57 ? 2000 + yy : 1900 + yy;
  const epoch = Date.UTC(year, 0, 1) + (doy - 1) * 86400000;
  const ndot2 = +l1.slice(33, 43);
  const o = { epoch, ndot2: Number.isFinite(ndot2) ? ndot2 : 0, inc: +l2.slice(8, 16), raan: +l2.slice(17, 25), ecc: +`0.${l2.slice(26, 33).trim()}`, argp: +l2.slice(34, 42), M: +l2.slice(43, 51), n: +l2.slice(52, 63) };
  return [o.epoch, o.inc, o.raan, o.ecc, o.argp, o.M, o.n].every(Number.isFinite) && o.n > 0 ? o : null;
}

function makeOrbit(tle) {
  const n0 = (tle.n * 2 * Math.PI) / 86400;                       // rad/s, Kozai
  const ci = cosd(tle.inc), e = tle.ecc, b2 = 1 - e * e, k2 = 0.5 * J2 * RE * RE;
  const a1 = Math.cbrt(MU / (n0 * n0));
  const d1 = (1.5 * k2 * (3 * ci * ci - 1)) / (a1 * a1 * b2 ** 1.5);
  const a0 = a1 * (1 - d1 / 3 - d1 * d1 - (134 / 81) * d1 ** 3);
  const d0 = (1.5 * k2 * (3 * ci * ci - 1)) / (a0 * a0 * b2 ** 1.5);
  const n = n0 / (1 + d0), a = Math.cbrt(MU / (n * n));            // Brouwer mean motion and axis
  const q = J2 * (RE / (a * b2)) ** 2;
  return {
    a, e, inc: tle.inc * RAD, epoch: tle.epoch,
    raanDot: -1.5 * n * q * ci, argpDot: 0.75 * n * q * (5 * ci * ci - 1), mDot: n + 0.75 * n * q * Math.sqrt(b2) * (3 * ci * ci - 1),
    raan0: tle.raan * RAD, argp0: tle.argp * RAD, M0: tle.M * RAD, ndot2: tle.ndot2,
  };
}
// Earth-centred inertial position (km) at `ms`.
function orbitEci(o, ms) {
  const t = (ms - o.epoch) / 1000, td = t / 86400;
  const M = o.M0 + o.mDot * t + 2 * Math.PI * o.ndot2 * td * td;
  const raan = o.raan0 + o.raanDot * t, argp = o.argp0 + o.argpDot * t;
  let E = M;
  for (let k = 0; k < 10; k++) E = E - (E - o.e * Math.sin(E) - M) / (1 - o.e * Math.cos(E));
  const xp = o.a * (Math.cos(E) - o.e), yp = o.a * Math.sqrt(1 - o.e * o.e) * Math.sin(E);
  const cw = Math.cos(argp), sw = Math.sin(argp), cO = Math.cos(raan), sO = Math.sin(raan), ci = Math.cos(o.inc), si = Math.sin(o.inc);
  return {
    x: (cO * cw - sO * sw * ci) * xp + (-cO * sw - sO * cw * ci) * yp,
    y: (sO * cw + cO * sw * ci) * xp + (-sO * sw + cO * cw * ci) * yp,
    z: sw * si * xp + cw * si * yp,
  };
}
function observerEcef(lat, lng, hKm = 0.2) {
  const e2 = F_WGS * (2 - F_WGS), N = RE / Math.sqrt(1 - e2 * sind(lat) ** 2);
  return { x: (N + hKm) * cosd(lat) * cosd(lng), y: (N + hKm) * cosd(lat) * sind(lng), z: (N * (1 - e2) + hKm) * sind(lat) };
}
function lookAngles(sat, ms, lat, lng) {
  const th = gmst(ms) * RAD;
  const x = Math.cos(th) * sat.x + Math.sin(th) * sat.y, y = -Math.sin(th) * sat.x + Math.cos(th) * sat.y, z = sat.z;
  const ob = observerEcef(lat, lng);
  const rx = x - ob.x, ry = y - ob.y, rz = z - ob.z;
  const S = sind(lat) * cosd(lng) * rx + sind(lat) * sind(lng) * ry - cosd(lat) * rz;
  const Ea = -sind(lng) * rx + cosd(lng) * ry;
  const Z = cosd(lat) * cosd(lng) * rx + cosd(lat) * sind(lng) * ry + sind(lat) * rz;
  const range = Math.hypot(rx, ry, rz);
  return { alt: Math.asin(Z / range) * DEG, az: rev(atan2d(Ea, -S)), range };
}
function sunlit(sat, ms) {
  const d = dayNum(ms), s = sunEcl(d), ecl = obliquity(d);
  const eq = eclToEq(s.lon, 0, ecl);
  const u = { x: cosd(eq.dec) * cosd(eq.ra), y: cosd(eq.dec) * sind(eq.ra), z: sind(eq.dec) };
  const dot = sat.x * u.x + sat.y * u.y + sat.z * u.z;
  if (dot > 0) return true;
  const perp = Math.hypot(sat.x - dot * u.x, sat.y - dot * u.y, sat.z - dot * u.z);
  return perp > RE;
}

// Visible passes between two instants: [{ start, peak, end (ms), max_alt, az (at the peak), from_az, to_az }].
function issPasses(tle, fromMs, toMs, lat, lng, stepS = 10) {
  const o = makeOrbit(tle);
  const out = [];
  let cur = null;
  for (let ms = fromMs; ms <= toMs; ms += stepS * 1000) {
    const sat = orbitEci(o, ms);
    const look = lookAngles(sat, ms, lat, lng);
    const ok = look.alt >= 10 && sunAt(ms, lat, lng).alt <= -6 && sunlit(sat, ms);
    if (ok) {
      if (!cur) cur = { start: ms, peak: ms, end: ms, max_alt: look.alt, az: look.az, from_az: look.az, to_az: look.az };
      cur.end = ms; cur.to_az = look.az;
      if (look.alt > cur.max_alt) Object.assign(cur, { peak: ms, max_alt: look.alt, az: look.az });
    } else if (cur) { out.push(cur); cur = null; }
  }
  if (cur) out.push(cur);
  return out.map((p) => ({ ...p, max_alt: Math.round(p.max_alt), az: Math.round(p.az), from_az: Math.round(p.from_az), to_az: Math.round(p.to_az) }));
}

// ------------------------------------------------------------------ meteor showers
// Peak dates (IMO calendar). A year listed in `years` overrides the usual day.
const SHOWERS = [
  { name: "Quadrantid", m: 1, d: 3, years: { 2027: "01-04" } },
  { name: "Lyrid", m: 4, d: 22 },
  { name: "Eta Aquariid", m: 5, d: 6 },
  { name: "Perseid", m: 8, d: 12, years: { 2027: "08-13" } },
  { name: "Orionid", m: 10, d: 21 },
  { name: "Leonid", m: 11, d: 17 },
  { name: "Geminid", m: 12, d: 14 },
  { name: "Ursid", m: 12, d: 22 },
];
const pad = (n) => String(n).padStart(2, "0");
// The shower whose peak is within a day of `date` (YYYY-MM-DD), or null.
function showerNear(date) {
  const y = +date.slice(0, 4);
  for (const s of SHOWERS) {
    for (const yr of [y - 1, y, y + 1]) {
      const peak = `${yr}-${(s.years && s.years[yr]) || `${pad(s.m)}-${pad(s.d)}`}`;
      if (Math.abs(T.daysBetween(peak, date)) <= 1) return { name: s.name, peak };
    }
  }
  return null;
}

// ------------------------------------------------------------------ the line
const height = (alt) => (alt >= 70 ? "high overhead" : alt >= 45 ? "high" : alt < 25 ? "low" : "");
function moonWords(m) {
  const f = m.fraction;
  const kind = f >= 0.97 ? "full moon" : f >= 0.6 ? "bright moon" : f >= 0.4 ? "half moon" : f >= 0.08 ? "crescent moon" : "thin crescent moon";
  const h = m.alt >= 60 ? "high" : m.alt < 20 ? "low" : "";
  return `a ${kind} ${h ? `${h} ` : ""}in the ${WORDS8[point8(m.az)]}`.replace(/^a ([aeiou])/i, "an $1");
}

// date: the CG morning (YYYY-MM-DD). tle: parsed TLE or null. Returns the sky items in order of interest (all of them; compose keeps two).
function skyItems(date, { lat, lng, tle = null, tz = T.TZ } = {}) {
  const items = [];
  const five = localMs(date, 5, 0, tz);
  if (tle) {
    let passes = [];
    try { passes = issPasses(tle, localMs(date, 4, 45, tz), localMs(date, 6, 15, tz), lat, lng); } catch { passes = []; }
    const best = passes.sort((a, b) => b.max_alt - a.max_alt)[0];
    if (best) {
      const h = height(best.max_alt);
      const where = best.max_alt >= 70 ? "overhead" : `in the ${COMPASS8[point8(best.az)]}`;
      items.push({ kind: "station", text: `the space station crosses ${h && h !== "high overhead" ? `${h} ` : ""}${where} at ${clock(best.peak, tz)}`, at: new Date(best.peak).toISOString(), max_alt: best.max_alt, az: best.az });
    }
  }
  const sh = showerNear(date);
  if (sh) items.push({ kind: "meteors", text: `the ${sh.name} meteor shower is at its peak`, peak: sh.peak });
  if (sunAt(five, lat, lng).alt <= -6) {
    const up = planets(five, lat, lng).filter((p) => p.alt >= 8);
    const p = up[0];
    if (p) items.push({ kind: "planet", name: p.name, text: `${p.name} is the bright one ${p.alt >= 60 ? "high overhead" : `${p.alt >= 45 ? "high " : p.alt < 20 ? "low " : ""}in the ${WORDS8[point8(p.az)]}`}`, mag: p.mag, alt: Math.round(p.alt), az: Math.round(p.az) });
    const m = moon(five, lat, lng);
    if (m.alt >= 5) items.push({ kind: "moon", text: moonWords(m), fraction: m.fraction, alt: Math.round(m.alt), az: Math.round(m.az) });
  }
  return items;
}

// -> "Tomorrow at 5: 34 F, the space station crosses low in the NW at 5:41, Venus is the bright one in the east."
function compose({ lead, temp_f = null, items = [] }) {
  const parts = [];
  if (Number.isFinite(temp_f)) parts.push(`${Math.round(temp_f)} F`);
  for (const it of items.slice(0, 2)) parts.push(it.text);
  const body = parts.length ? parts.join(", ") : "Camp Gladiator";
  return `${lead}: ${body}.`;
}

// Which CG morning this moment belongs to, if any: 18:00-23:59 before a CG day, 00:00-05:59 on it. cgDays: Mon = 0 ... Sun = 6.
function windowFor(ms, cgDays, tz = T.TZ) {
  const days = new Set((cgDays || []).map(Number));
  const today = T.today(new Date(ms), tz), hour = T.localHour(new Date(ms), tz);
  const dow = (iso) => (new Date(iso + "T12:00:00Z").getUTCDay() + 6) % 7;
  if (hour >= 18) { const d = T.addDays(today, 1); return days.has(dow(d)) ? { date: d, lead: "Tomorrow at 5", shown_on: today } : null; }
  if (hour < 6) return days.has(dow(today)) ? { date: today, lead: "This morning at 5", shown_on: today } : null;
  return null;
}

const TLE_URL = "https://celestrak.org/NORAD/elements/gp.php?CATNR=25544&FORMAT=tle";
const FORECAST = "https://api.open-meteo.com/v1/forecast";

// The service part: caches (orbit once a day, temperature for an hour), failures park a source for 15 minutes.
// SKY_NOW (an ISO instant) pins the clock for tests and smoke.
const envNow = () => (process.env.SKY_NOW ? Date.parse(process.env.SKY_NOW) : Date.now());
function create({ fetchImpl = (...a) => fetch(...a), now = envNow, home = null, timeoutMs = 3000, tz = T.TZ } = {}) {
  const offline = () => String(process.env.SKY_FETCH || "").toLowerCase() === "off";
  const where = () => home || require("../access/home").get();
  let tle = null, tleAt = 0, tleDownUntil = 0;
  const temps = new Map();
  let tempDownUntil = 0;
  async function getText(url) {
    const r = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), headers: { "user-agent": "family apps (apps.family.example)" } });
    if (!r.ok) throw new Error(`sky ${r.status}`);
    return r.text();
  }
  async function orbit() {
    if (offline()) return null;
    if (tle && now() - tleAt < 24 * 3600e3) return tle;
    if (now() < tleDownUntil) return tle && now() - tle.epoch < 3 * 86400e3 ? tle : null;
    try {
      const t = parseTle(await getText(TLE_URL));
      if (!t) throw new Error("bad orbit");
      tle = t; tleAt = now();
      return tle;
    } catch {
      tleDownUntil = now() + 15 * 60e3;
      return tle && now() - tle.epoch < 3 * 86400e3 ? tle : null;
    }
  }
  async function tempAt5(date, { lat, lng }) {
    if (offline()) return null;
    const hit = temps.get(date);
    if (hit && now() - hit.at < 3600e3) return hit.value;
    if (now() < tempDownUntil) return null;
    try {
      const j = JSON.parse(await getText(`${FORECAST}?latitude=${lat.toFixed(3)}&longitude=${lng.toFixed(3)}&hourly=temperature_2m&temperature_unit=fahrenheit&timezone=${encodeURIComponent(tz)}&start_date=${date}&end_date=${date}`));
      const times = (j.hourly && j.hourly.time) || [], vals = (j.hourly && j.hourly.temperature_2m) || [];
      const i = times.indexOf(`${date}T05:00`);
      const value = i >= 0 && Number.isFinite(vals[i]) ? Math.round(vals[i]) : null;
      temps.set(date, { at: now(), value });
      return value;
    } catch {
      tempDownUntil = now() + 15 * 60e3;
      return null;
    }
  }
  // -> null outside the window, else { date, lead, shown_on, temp_f, items (at most two), text }. Never throws.
  async function line({ cgDays } = {}) {
    const w = windowFor(now(), cgDays, tz);
    if (!w) return null;
    const at = where();
    const [t, orb] = await Promise.all([tempAt5(w.date, at).catch(() => null), orbit().catch(() => null)]);
    let items = [];
    try { items = skyItems(w.date, { lat: at.lat, lng: at.lng, tle: orb, tz }); } catch { items = []; }
    items = items.slice(0, 2);
    return { ...w, temp_f: t, items, text: compose({ lead: w.lead, temp_f: t, items }) };
  }
  return { line, orbit, tempAt5, reset: () => { tle = null; tleAt = 0; tleDownUntil = 0; temps.clear(); tempDownUntil = 0; } };
}

module.exports = { create, compose, windowFor, skyItems, issPasses, planets, moon, sunAt, showerNear, parseTle, localMs, clock, TLE_URL, SHOWERS };
