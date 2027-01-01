import { mergeConfig } from "vitest/config";

import base from "../../vitest.config.ts";
import { withProofRecorder } from "./lib/ci-proof-configuration.mjs";
import { ciTestLedgerConfiguration } from "./lib/ci-test-ledger-configuration.mjs";
import { ciTestInclude } from "./lib/ci-test-selection.mjs";
import CiTestSequencer from "./lib/ci-test-sequencer.mjs";
import { nameBuildToolFolders } from "./lib/test-user-state.mjs";

// Here, before the toolchain digest is computed and any worker starts.
nameBuildToolFolders();

const ledger = ciTestLedgerConfiguration();
const config = mergeConfig(base, { test: { sequence: { sequencer: CiTestSequencer }, ...ledger } });
// ADR-0725: a pull request's plan names the units it affects; without them every test runs.
// mergeConfig would append to the base list, so the selection replaces it.
const include = ciTestInclude(process.env.LERVO_CI_TEST_UNITS, config.test.include);
// ADR-1183, step 3: a whole run of `main` also records the functions that each file ran.
export default { ...config, test: withProofRecorder({ ...config.test, ...include }) };
