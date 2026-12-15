// Line icons in the navigation (2026-12-09): every app the bar or the hub lists has a symbol in the ONE sprite, shared/icons/apps.svg.
// Run: node --test shared\test\*.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const sprite = fs.readFileSync(path.join(ROOT, "shared", "icons", "apps.svg"), "utf8");
const symbols = new Set([...sprite.matchAll(/<symbol id="app-([\w-]+)"/g)].map((m) => m[1]));
const navSrc = fs.readFileSync(path.join(ROOT, "shared", "nav.js"), "utf8");
// nav.js APPS rows: ["/path/", "Label", "emoji", "token", "#literal", flag, "key"]
const navKeys = [...navSrc.matchAll(/^\s*\["\/[^"]*",\s*"[^"]*",\s*"[^"]*",\s*"[\w-]+",\s*"#[0-9a-f]+",\s*[^,]+,\s*"([\w-]+)"\]/gim)].map((m) => m[1]);

test("nav.js lists the apps (the pattern still matches its APPS table)", () => {
  assert.ok(navKeys.length >= 25, `found ${navKeys.length} keys`);
  assert.ok(navKeys.includes("house") && navKeys.includes("tech"));
});

test("every app key in nav.js has a symbol in the sprite", () => {
  for (const k of navKeys) assert.ok(symbols.has(k), `no symbol app-${k} in shared/icons/apps.svg`);
});

test("every app in Hub/src/apps.js has a symbol in the sprite", () => {
  const apps = require(path.join(ROOT, "Hub", "src", "apps.js"));
  for (const a of apps) assert.ok(symbols.has(a.key), `no symbol app-${a.key}`);
});

test("the sprite is self-contained line art: no outside links, no scripts, colour from the page", () => {
  assert.doesNotMatch(sprite, /<script|href=|xlink:|https?:\/\/(?!www\.w3\.org\/2000\/svg)/i);
  for (const m of sprite.matchAll(/<symbol [^>]*>/g)) {
    assert.match(m[0], /viewBox="0 0 24 24"/);
    assert.match(m[0], /stroke="currentColor"/, "each symbol carries its own stroke (a <use> copy does not inherit from the sprite root)");
    assert.match(m[0], /fill="none"/);
  }
  assert.ok(fs.existsSync(path.join(ROOT, "shared", "icons", "LICENSE-lucide.txt")), "Lucide's ISC notice is kept");
});

test("famIcon draws the symbol in the given colour with the emoji as the fallback", () => {
  const { famIcon } = require(path.join(ROOT, "shared", "nav.js"));
  const h = famIcon("house", "🏡", "var(--gold,#f5c451)");
  assert.match(h, /<use href="#app-house"><\/use>/);
  assert.match(h, /style="color:var\(--gold,#f5c451\)"/);
  assert.match(h, /<span class="famemo">🏡<\/span>/);
  assert.match(h, /aria-hidden="true"/);
});

test("the hub's tiles use the same markup", () => {
  const C = require(path.join(ROOT, "Hub", "public", "home-core.js"));
  const h = C.iconHtml("hottub", "♨️");
  assert.match(h, /<svg class="famic"[^>]*><use href="#app-hottub"><\/use><\/svg><span class="famemo">♨️<\/span>/);
  assert.match(C.iconHtml('x"><script>', ""), /#app-xscript"/, "the key cannot break out of the attribute");
});
