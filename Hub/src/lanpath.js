/*
 * lanpath.js - is this request coming through LanPath (the house-network path used while the internet is down)? HB-10, 2026-11-04.
 *
 * LanPath (C:\Apps\LanPath, Caddy) strips every Cf-* header, so on that path nobody signed in through Cloudflare and everyone gets the
 * family view. Cloudflare's tunnel always adds Cf-Ray. The hub itself listens on 127.0.0.1 only, so the only way to reach it with the
 * public hostname and no Cloudflare header is LanPath. A request straight to 127.0.0.1:7800 (tests, the smoke test, the HQ PC itself)
 * has another Host and is never reported as LanPath. This only drives a calm banner: it grants nothing.
 */
const HOSTS = new Set(["apps.family.example"]);

function isLanPath(get) {
  const host = String(get("host") || "").toLowerCase().replace(/:\d+$/, "");
  if (!HOSTS.has(host)) return false;
  return !get("cf-ray") && !get("cf-connecting-ip") && !get("cf-access-authenticated-user-email");
}

module.exports = { isLanPath };
