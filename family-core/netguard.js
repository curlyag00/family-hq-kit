/*
 * netguard.js - one answer to "is this address on the public internet?" for every app that fetches a link someone gave it
 * (CR-1, code review 2026-12-07). Used by Recipes (src/fetchpage.js) and Deals (src/pricefetch.js).
 *
 * Why it exists: both apps had their own copy that only knew the dotted form of an IPv4-mapped IPv6 address. `new URL()` rewrites
 * http://[::ffff:127.0.0.1]/ to http://[::ffff:7f00:1]/, and Node does not call a custom `lookup` for an IP literal, so that link
 * reached the HQ PC itself (reproduced 2026-12-07). Here an IPv6 address is parsed to its 16 bytes first, and every range that
 * carries an IPv4 address inside it (mapped, compatible, NAT64, 6to4) is judged by that IPv4 address.
 *
 *   isPrivateAddress(ip)       true for anything that is not an ordinary public unicast address (also for garbage)
 *   isBlockedHostname(host)    true for localhost / .localhost / .local / .internal / .lan / .home.arpa (a trailing dot ignored)
 *   checkHost(host)            throws "That address is not on the public internet." for either of the above (an IP literal or a name)
 *   safeLookup                 a dns.lookup replacement for http(s).request / net.connect: refuses a name if ANY of its addresses is private
 *   guardedGet(url, opts)      one GET over http(s).request with safeLookup, a size cap and a timeout; no redirects followed
 *                              -> { status, headers: { get(name) }, text() }  (the shape Deals' safeGet expects from fetch)
 */
const http = require("http");
const https = require("https");
const dns = require("dns");
const net = require("net");

const REFUSED = "That address is not on the public internet.";

function privateV4(ip) {
  const p = String(ip).split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p;
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) || a >= 224;
}

// "::ffff:7f00:1" -> [16 bytes], or null when it is not an IPv6 address.
function v6bytes(addr) {
  let s = String(addr).toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  if (!net.isIPv6(s)) return null;
  const tail = s.match(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (tail) {
    const q = tail.slice(1).map(Number);
    s = s.slice(0, -tail[0].length) + ((q[0] << 8) | q[1]).toString(16) + ":" + ((q[2] << 8) | q[3]).toString(16);
  }
  let groups;
  if (s.includes("::")) {
    const [h, t] = s.split("::");
    const hp = h ? h.split(":") : [], tp = t ? t.split(":") : [];
    groups = [...hp, ...Array(8 - hp.length - tp.length).fill("0"), ...tp];
  } else groups = s.split(":");
  if (groups.length !== 8) return null;
  const out = [];
  for (const g of groups) { const n = parseInt(g || "0", 16); out.push((n >> 8) & 255, n & 255); }
  return out;
}

const v4of = (b, i) => `${b[i]}.${b[i + 1]}.${b[i + 2]}.${b[i + 3]}`;

function isPrivateAddress(addr) {
  const s = String(addr || "").replace(/^\[|\]$/g, "");
  if (net.isIPv4(s)) return privateV4(s);
  const b = v6bytes(s);
  if (!b) return true;
  const zero = (from, to) => b.slice(from, to).every((x) => x === 0);
  if (zero(0, 10) && b[10] === 0xff && b[11] === 0xff) return privateV4(v4of(b, 12));        // ::ffff:0:0/96 mapped
  if (zero(0, 12)) return true;                                                              // ::/96 (::, ::1, IPv4-compatible)
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) {                    // 64:ff9b::/96 NAT64, 64:ff9b:1::/48 local NAT64
    return !(zero(4, 12)) || privateV4(v4of(b, 12));
  }
  if (b[0] === 0x20 && b[1] === 0x02) return privateV4(v4of(b, 2));                          // 2002::/16 6to4
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x00) return true;         // 2001::/32 Teredo
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return true;         // 2001:db8::/32 documentation
  if (b[0] === 0x01 && b[1] === 0x00 && zero(2, 8)) return true;                             // 100::/64 discard
  if ((b[0] & 0xfe) === 0xfc) return true;                                                   // fc00::/7 unique local
  if (b[0] === 0xfe && (b[1] & 0x80) === 0x80) return true;                                  // fe80::/10 link-local, fec0::/10 site-local
  if (b[0] === 0xff) return true;                                                            // ff00::/8 multicast
  return false;
}

function isBlockedHostname(host) {
  const h = String(host || "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  return !h || /^(localhost|.*\.localhost|.*\.local|.*\.internal|.*\.lan|.*\.home\.arpa)$/.test(h);
}

function checkHost(host) {
  const h = String(host || "").replace(/^\[|\]$/g, "");
  if (isBlockedHostname(h)) throw Object.assign(new Error(REFUSED), { code: "EPRIVATE" });
  if (net.isIP(h) && isPrivateAddress(h)) throw Object.assign(new Error(REFUSED), { code: "EPRIVATE" });
}

function safeLookup(hostname, options, cb) {
  if (typeof options === "function") { cb = options; options = {}; }
  dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return cb(err);
    if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) return cb(Object.assign(new Error(REFUSED), { code: "EPRIVATE" }));
    if (options && options.all) return cb(null, addrs);
    cb(null, addrs[0].address, addrs[0].family);
  });
}

// One GET, every connection through safeLookup (so a name that resolves into the house, or switches to it after a check, is refused).
function guardedGet(url, { headers = {}, timeoutMs = 10000, maxBytes = 1500000, lookup = safeLookup, signal } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); checkHost(u.hostname); } catch (e) { return reject(e); }
    if (u.protocol !== "http:" && u.protocol !== "https:") return reject(new Error("Only http and https links work."));
    const mod = u.protocol === "https:" ? https : http;
    const req = mod.request(u, { method: "GET", lookup, timeout: timeoutMs, headers: { "Accept-Encoding": "identity", ...headers }, signal }, (res) => {
      const chunks = []; let n = 0;
      res.on("data", (c) => { if (n < maxBytes) { chunks.push(c); n += c.length; } else res.destroy(); });
      const done = () => {
        const body = Buffer.concat(chunks).subarray(0, maxBytes).toString("utf8");
        resolve({ status: res.statusCode, headers: { get: (k) => { const v = res.headers[String(k).toLowerCase()]; return v == null ? null : String(v); } }, text: async () => body });
      };
      res.on("end", done); res.on("close", done); res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("The site took too long to answer.")));
    req.on("error", reject);
    req.end();
  });
}

module.exports = { isPrivateAddress, isBlockedHostname, checkHost, safeLookup, guardedGet, privateV4, v6bytes, REFUSED };
