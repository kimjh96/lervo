// Which runs test only the files without a proof, and which run everything they always did (ADR-1211,
// decision 5).
import { WHOLE_REASON } from "./ci-landed-push.mjs";
import { RELEASE_CANDIDATE_BRANCHES } from "./ci-release-metadata.mjs";
import { judgesTests } from "./ci-test-selection.mjs";

/** The value of the repository variable `LERVO_CI_TEST_PROOFS` with which the choice decides. */
export const PROOFS_DECIDE = "on";
/** The `testSelection` of a run whose shards leave out what older passes prove. */
export const WITHOUT_PROOF = "unproven";
/** The events of a pull request, of a landing that is checked as one, and of a push to `main`. */
const PROOF_EVENTS = new Set(["pull_request", "push"]);
/** Why a plan runs every test when nobody can say what a change or a red `main` reaches. */
const NOT_KNOWN = new Set(["workspace_unreadable", "main_red_unreadable", "main_red_not_tests"]);

/** Whether a run of `eventName` may take proofs at all. `headRef`: the pull request's own branch. */
const mayTakeProofs = ({ eventName, headRef, landedPush }) =>
  eventName === "push"
    ? landedPush?.reason === WHOLE_REASON.notLanded
    : eventName === "pull_request" && !RELEASE_CANDIDATE_BRANCHES.includes(headRef);

/**
 * `selection`, or one that the choice by proofs takes the place of. It keeps the units that it would
 * have run, which the report of the choice compares. `proofs` is the repository variable's value,
 * `paths` are the changed paths or `null`, and `landedPush` is `readLandedPush`'s answer for a push to
 * `main`. Only one whose tree no landing had takes proofs. A forced one runs every test, because only
 * that clears a red `main`, and without an answer of GitHub nobody knows whether it would be forced.
 */
export function withoutProven(selection, { proofs, eventName, headRef, landedPush, paths }) {
  const taken =
    proofs === PROOFS_DECIDE &&
    mayTakeProofs({ eventName, headRef, landedPush }) &&
    paths !== null &&
    !paths.some(judgesTests) &&
    !NOT_KNOWN.has(selection.testSelectionReason);
  return taken ? { ...selection, testSelection: WITHOUT_PROOF } : selection;
}

/**
 * Whether a run records the functions of its tests because later runs take its passes: once the choice
 * decides, each pull request, landing, and push to `main` does, whatever made it run every test.
 */
export const recordsForProofs = ({ proofs, eventName, plan }) =>
  proofs === PROOFS_DECIDE &&
  PROOF_EVENTS.has(eventName) &&
  plan.coverage === "full" &&
  [WITHOUT_PROOF, "full"].includes(plan.testSelection);
