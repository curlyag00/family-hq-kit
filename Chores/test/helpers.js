// Shared setup for the tests: since 2026-11-05 a thin wrapper over family-core/testkit.js (temp data dir, temp people file with Alex, Sam and
// three kids, HTTP client with the Access email header; HUB_PUSH=off). Call setup() BEFORE requiring ../src/server.
const kit = require("../../family-core/testkit");

module.exports = {
  EMAILS: kit.EMAILS,
  setup: () => kit.setup({ dataEnv: "CHORES_DATA_DIR", prefix: "chores-test-" }),
  client: kit.client,
};
