// The package bundles no dependency; its tests borrow better-sqlite3 and express from an app that has them installed.
const { createRequire } = require("module");
const path = require("path");
const from = createRequire(path.join(__dirname, "..", "..", "House", "package.json"));
module.exports = { Database: from("better-sqlite3"), express: from("express") };
