// CR-8 (2026-12-07): the hub signs who the viewer is (access/viewer.js). One signer for the proxy and every call the hub makes as a viewer.
// The private key is data/viewer-sign.key (made by access/make-viewer-keys.js; HUB_VIEWER_KEY for tests / the smoke test). Without it
// the hub sends the plain email header only, as before.
const path = require("path");
module.exports = require("../../access/viewer").signer(process.env.HUB_VIEWER_KEY || path.join(__dirname, "..", "data", "viewer-sign.key"));
