const test = require("node:test");
const assert = require("node:assert");
const { isLanPath } = require("../src/lanpath");

const req = (h) => (k) => h[k.toLowerCase()];

test("the public hostname with no Cloudflare header is the LanPath family view", () => {
  assert.strictEqual(isLanPath(req({ host: "apps.family.example" })), true);
  assert.strictEqual(isLanPath(req({ host: "Apps.family.example:443" })), true);
});

test("through Cloudflare (Cf-Ray, Cf-Connecting-Ip or an Access email) it is never LanPath", () => {
  assert.strictEqual(isLanPath(req({ host: "apps.family.example", "cf-ray": "8abc-DFW" })), false);
  assert.strictEqual(isLanPath(req({ host: "apps.family.example", "cf-connecting-ip": "1.2.3.4" })), false);
  assert.strictEqual(isLanPath(req({ host: "apps.family.example", "cf-access-authenticated-user-email": "a@b.c" })), false);
});

test("a direct visit (127.0.0.1, another hostname or no Host) is never reported as LanPath", () => {
  assert.strictEqual(isLanPath(req({ host: "127.0.0.1:7800" })), false);
  assert.strictEqual(isLanPath(req({ host: "evil.example" })), false);
  assert.strictEqual(isLanPath(req({})), false);
});
