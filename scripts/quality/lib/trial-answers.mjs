// What a trial can answer and why it gave none, and the words the report says each with (ADR-1090).
// The trial decides on these codes only, so its wording changes here and nowhere else.
export const OUTCOME = Object.freeze({
  noticed: "noticed",
  left: "left",
  endless: "endless",
  unknown: "unknown",
});

export const REASON = Object.freeze({
  noTest: "no_test",
  timeOver: "time_over",
  noneTells: "none_tells",
  notReached: "not_reached",
  notRun: "not_run",
  failsUnchanged: "fails_unchanged",
  neverLoads: "never_loads",
  runFailed: "run_failed",
  notAProgram: "not_a_program",
  failsAfterwards: "fails_afterwards",
});

const WORDS = {
  [REASON.noTest]: "no test names it",
  [REASON.timeOver]: "the time was over",
  [REASON.noneTells]: "none of its tests can tell",
  [REASON.notAProgram]: "the file without it is no program",
  [REASON.failsAfterwards]: "afterwards this test failed with nothing taken out:",
  [REASON.notReached]: "not reached",
  [REASON.notRun]: "the root test configuration does not run it",
  [REASON.failsUnchanged]: "it fails with nothing taken out",
  [REASON.neverLoads]: "it never loads the file",
  [REASON.runFailed]: "the run failed:",
};

/** The words of a reason. `detail` is what only this case has: a place, or a failure's own message. */
export const reasonWords = ({ code, detail }) =>
  detail === undefined ? WORDS[code] : `${WORDS[code]} ${detail}`;
