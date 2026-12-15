/*
 * preload.js - loaded into the HUB's process only (node --require), so the real, unmodified hub talks to the smoke test's copies of the apps.
 * Hub\src\apps.js names each app by its real port; SMOKE_PORT_MAP ({"7801": 31234, ...}) says where the copy of it is listening this time.
 * Nothing in the hub's own code knows about it.
 */
const Module = require("module");
const map = JSON.parse(process.env.SMOKE_PORT_MAP || "{}");
const orig = Module._load;
Module._load = function (request, parent, isMain) {
  const out = orig.apply(this, arguments);
  if (Array.isArray(out) && out.length && out.every((a) => a && a.key && a.target) && !out.__smoke) {
    for (const a of out) {
      const u = new URL(a.target);
      if (map[u.port]) { u.port = String(map[u.port]); a.target = u.origin; }
    }
    Object.defineProperty(out, "__smoke", { value: true, enumerable: false });
  }
  return out;
};
