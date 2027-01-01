"use strict";

/**
 * How the record of Vitest's global setup is told from those of test files (ADR-1225): its role, the
 * mark that ends it, and the name that stands for its file. Vitest bundles its configuration, which
 * reads these names, so this file requires nothing.
 */
module.exports = {
  CI_TEST_SETUP_ROLE: "setup",
  CI_TEST_SETUP_END: "setup",
  CI_TEST_SETUP: "<global setup>",
};
