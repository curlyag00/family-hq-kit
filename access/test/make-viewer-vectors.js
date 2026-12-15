// Makes access/test/viewer-vectors.json: fixed cases for viewer.js AND viewer.py (CR.1 step 3, 2026-12-14). Throwaway keys made here,
// never the real ones. Run again only to change the cases: node access/test/make-viewer-vectors.js
"use strict";
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const V = require("../viewer");

const pair = () => crypto.generateKeyPairSync("ed25519");
const hub = pair(), asst = pair(), stranger = pair();
const pem = (k) => k.publicKey.export({ type: "spki", format: "pem" });
const now = 1765700000;
const ALEX = "alex@example.com", KID = "kid@example.com";
const good = V.sign(hub.privateKey, ALEX, now);
const [, gts, gsig] = good.split("|");
const cases = [
  ["valid (hub key)", good, ALEX, "ok", ""],
  ["valid (Assistant key), header in other case and spaces", V.sign(asst.privateKey, "Alex@Example.com", now - 10), " ALEX@example.com ", "ok", ""],
  ["59 s old", V.sign(hub.privateKey, ALEX, now - 59), ALEX, "ok", ""],
  ["expired", V.sign(hub.privateKey, ALEX, now - 61), ALEX, "bad", "expired"],
  ["from the future", V.sign(hub.privateKey, ALEX, now + 30), ALEX, "bad", "from the future"],
  ["wrong key", V.sign(stranger.privateKey, ALEX, now), ALEX, "bad", "bad signature"],
  ["tampered email", `${KID}|${gts}|${gsig}`, KID, "bad", "bad signature"],
  ["tampered time", `${ALEX}|${Number(gts) - 1}|${gsig}`, ALEX, "bad", "bad signature"],
  ["header email differs", good, KID, "bad", "signed email differs from the header"],
  ["missing, with an email", "", ALEX, "unsigned", "email without a signature"],
  ["missing, no email", "", "", "anonymous", ""],
  ["not a signature", "x|y|z", ALEX, "bad", "not a signature"],
];
const out = { _note: "Made by make-viewer-keys-style throwaway keys in make-viewer-vectors.js; read by viewer.test.js and test_viewer.py.", now,
  pubkeys: [pem(hub), pem(asst)],
  cases: cases.map(([name, signed, plain, verdict, reason]) => ({ name, signed, plain, verdict, reason })) };
fs.writeFileSync(path.join(__dirname, "viewer-vectors.json"), JSON.stringify(out, null, 1) + "\n");
console.log("wrote", out.cases.length, "cases");
