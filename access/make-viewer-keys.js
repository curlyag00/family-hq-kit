/*
 * make-viewer-keys.js - make the Ed25519 key pairs for the signed viewer (CR-8, 2026-12-07). Run once, as Alex (he can write access\):
 *   node access\make-viewer-keys.js            makes any pair that is missing; never overwrites
 *   node access\make-viewer-keys.js --rotate   replaces both pairs (restart FamilyHub and Assistant afterwards)
 * Private keys go to Hub\data\viewer-sign.key and Assistant\data\viewer-sign.key (their folder grants: only that service, Alex, admins);
 * public keys to access\viewer-sign.pub and access\assistant-sign.pub (every service reads access\). Prints no key material.
 * Options for tests: --root <folder> (instead of C:\Apps).
 */
"use strict";
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

function make(root, { rotate = false } = {}) {
  const pairs = [
    { priv: path.join(root, "Hub", "data", "viewer-sign.key"), pub: path.join(root, "access", "viewer-sign.pub") },
    { priv: path.join(root, "Assistant", "data", "viewer-sign.key"), pub: path.join(root, "access", "assistant-sign.pub") },
  ];
  const done = [];
  for (const p of pairs) {
    if (!rotate && fs.existsSync(p.priv) && fs.existsSync(p.pub)) { done.push(`kept ${p.pub}`); continue; }
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    fs.mkdirSync(path.dirname(p.priv), { recursive: true });
    fs.mkdirSync(path.dirname(p.pub), { recursive: true });
    fs.writeFileSync(p.priv + ".tmp", privateKey.export({ type: "pkcs8", format: "pem" }));
    fs.renameSync(p.priv + ".tmp", p.priv);
    fs.writeFileSync(p.pub + ".tmp", publicKey.export({ type: "spki", format: "pem" }));
    fs.renameSync(p.pub + ".tmp", p.pub);
    done.push(`made ${p.pub} (and its private key)`);
  }
  return done;
}

if (require.main === module) {
  const a = process.argv.slice(2);
  const i = a.indexOf("--root");
  const root = i >= 0 ? a[i + 1] : path.join(__dirname, "..");
  for (const line of make(root, { rotate: a.includes("--rotate") })) console.log(line);
}

module.exports = { make };
