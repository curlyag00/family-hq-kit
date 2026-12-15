// Shared setup for the tests: a thin wrapper over family-core/testkit.js (temp data dir, temp people file with Alex, Sam and three kids,
// an HTTP client that sends the Access email header; HUB_PUSH=off so a test never buzzes a phone). Call setup() BEFORE requiring ../src/server.
const kit = require("../../family-core/testkit");

module.exports = {
  EMAILS: kit.EMAILS,
  setup: () => kit.setup({ dataEnv: "{{ENVPREFIX}}_DATA_DIR", prefix: "{{KEY}}-test-" }),
  client: kit.client,
};
