import { mergeConfig } from "vitest/config";

import base from "../../vitest.config.ts";
import { ciTestLedgerConfiguration } from "./lib/ci-test-ledger-configuration.mjs";
import { ciTestInclude } from "./lib/ci-test-selection.mjs";
import CiTestSequencer from "./lib/ci-test-sequencer.mjs";

const ledger = ciTestLedgerConfiguration();
const config = mergeConfig(base, {
  test: { sequence: { sequencer: CiTestSequencer }, ...ledger },
});
// ADR-0725: a pull request's plan names the units it affects; without them every test runs.
const include = ciTestInclude(process.env.LERVO_CI_TEST_UNITS, config.test.include);
// mergeConfig would append to the base list, so the selection replaces it.
export default { ...config, test: { ...config.test, ...include } };
