import { mkdtempSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Points `name` at a private directory made below `parent`, never at one the environment brought:
 * an agent's session sets the Lervo state variables to the host's real state, and a test run there
 * registered its temporary repositories in the owner's registry (pli_2184372e). The directory made
 * for this test process is kept across its test files, so each process makes one.
 */
function isolate(parent, name, prefix) {
  const own = `LERVO_TEST_OWN_${name}`;
  if (process.env[own] !== undefined && process.env[name] === process.env[own]) return;
  process.env[name] = mkdtempSync(resolve(parent, prefix));
  process.env[own] = process.env[name];
}

/** Gives this test process private Lervo state below `parent`, and no agent's identity. */
export function isolateTestUserState(parent) {
  // ADR-0470: every test process reads and writes a private user state directory, so no test can
  // touch the developer's host repository registry, continuity policy, host resident status, or
  // user services. A test that needs another directory stubs its own.
  isolate(parent, "LERVO_USER_STATE_DIRECTORY", "user-state-");
  // User capability discovery (ADR-0565) otherwise probes `~/.lervo/capabilities/packages`, so a
  // developer's installed capabilities could change results and the CI ledger records host state.
  isolate(parent, "LERVO_USER_CAPABILITY_ROOT", "user-capabilities-");
  // The host's check slots (ADR-0793): a test that runs a verification suite takes a slot. In the
  // host's line it would wait behind every agent's checks, and the vitest run that started it may
  // already hold one of them.
  isolate(parent, "LERVO_CHECK_SLOT_DIRECTORY", "check-slots-");
  // A hosted agent's session names its agent and conversation in the environment. A test run there
  // would act as that agent in its own fixture, which does not know it: hiring in a new repository
  // then failed only in an agent's session, never in CI. A test that needs an identity sets its own.
  delete process.env.LERVO_AGENT_ID;
  delete process.env.LERVO_CONVERSATION_ID;
  delete process.env.LERVO_SESSION_LABEL;
  // A pull request's shard runs with the units its plan selected (ADR-0725). A test that loads the
  // CI configuration itself must see the configuration as written, not that shard's selection.
  delete process.env.LERVO_CI_TEST_UNITS;
  // The same holds for the profile the plan handed the shard (ADR-0779): a test of the sequencer
  // places by the committed profile.
  delete process.env.LERVO_CI_TEST_PROFILE;
}
