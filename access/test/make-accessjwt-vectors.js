// Writes accessjwt-vectors.json: a throwaway RSA key pair (only the PUBLIC half is saved), a settings block and tokens with
// the verdict judge() must give at a fixed time. accessjwt.test.js and test_accessjwt.py both read it, so Node and Python
// are held to the same answers. Run again only to add a case: node access\test\make-accessjwt-vectors.js
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };

const ISS = "https://test-team.cloudflareaccess.com";
const AUD = "a".repeat(64), AUD2 = "b".repeat(64);
const NOW = 1800000000;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function sign(head, claims, key = privateKey) {
  const data = `${b64(head)}.${b64(claims)}`;
  return `${data}.${crypto.sign("RSA-SHA256", Buffer.from(data), key).toString("base64url")}`;
}
const H = { alg: "RS256", kid: "k1", typ: "JWT" };
const C = { iss: ISS, aud: [AUD], email: "alex@x.example", iat: NOW - 100, nbf: NOW - 100, exp: NOW + 3600, sub: "abc", type: "app" };

const good = sign(H, C);
const [h0, p0] = good.split(".");
const cases = [
  ["ok", good, "alex@x.example", "ok"],
  ["ok, header email in other case", good, "Alex@X.example", "ok"],
  ["ok, no email header (token alone)", good, "", "ok"],
  ["ok, second audience as a plain string", sign(H, { ...C, aud: AUD2 }), "alex@x.example", "ok"],
  ["ok, inside the clock skew after exp", sign(H, { ...C, exp: NOW - 30 }), "alex@x.example", "ok"],
  ["mismatch: header claims someone else", good, "kid@x.example", "mismatch"],
  ["wrong issuer", sign(H, { ...C, iss: "https://evil.cloudflareaccess.com" }), "alex@x.example", "invalid"],
  ["wrong audience", sign(H, { ...C, aud: ["c".repeat(64)] }), "alex@x.example", "invalid"],
  ["expired", sign(H, { ...C, exp: NOW - 120 }), "alex@x.example", "invalid"],
  ["no exp", sign(H, { ...C, exp: undefined }), "alex@x.example", "invalid"],
  ["not yet valid", sign(H, { ...C, nbf: NOW + 600 }), "alex@x.example", "invalid"],
  ["issued in the future", sign(H, { ...C, iat: NOW + 600 }), "alex@x.example", "invalid"],
  ["payload changed after signing", `${h0}.${b64({ ...C, email: "kid@x.example" })}.${good.split(".")[2]}`, "kid@x.example", "invalid"],
  ["signed by another key with our kid", sign(H, C, other.privateKey), "alex@x.example", "invalid"],
  ["alg none", `${b64({ alg: "none", kid: "k1" })}.${p0}.`, "alex@x.example", "invalid"],
  ["alg HS256", `${b64({ alg: "HS256", kid: "k1" })}.${p0}.${crypto.createHmac("sha256", "x").update("y").digest("base64url")}`, "alex@x.example", "invalid"],
  ["unknown key id", sign({ ...H, kid: "k9" }, C), "alex@x.example", "unknown-kid"],
  ["garbage", "not-a-token", "alex@x.example", "invalid"],
  ["two parts", `${h0}.${p0}`, "alex@x.example", "invalid"],
  ["unreadable header", `!!!.${p0}.${good.split(".")[2]}`, "alex@x.example", "invalid"],
].map(([name, token, header_email, verdict]) => ({ name, token, header_email, verdict }));

const out = {
  _note: "Test vectors for accessjwt.js / accessjwt.py. A throwaway test key; nothing here is a secret. Made by make-accessjwt-vectors.js.",
  now: NOW,
  settings: { issuer: ISS, audiences: [AUD, AUD2] },
  jwks: { keys: [jwk] },
  cases,
};
fs.writeFileSync(path.join(__dirname, "accessjwt-vectors.json"), JSON.stringify(out, null, 1) + "\n");
console.log(`wrote ${cases.length} cases`);
