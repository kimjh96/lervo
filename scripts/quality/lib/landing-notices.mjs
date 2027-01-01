// What the landing queue tells a requester (ADR-1047): each outcome's fixed code first, then what
// happened and what to do next. Outcomes also carry the exit code of `landing.mjs`.
import { MAIN_BRANCH } from "./ci-main-moved.mjs";
import { CONFLICTING } from "./landing-merge-state.mjs";
import { RUN_ATTEMPTS_LIMIT, SILENCE_LIMIT_HOURS } from "./landing-verdict.mjs";

/** The exit codes of `landing.mjs`. */
const EXIT = {
  done: 0,
  refused: 2,
  leftQueue: 3,
  headReplaced: 4,
  notMerged: 5,
  setAside: 6,
  codeUnread: 7,
  stepsFail: 8,
};

const OUTCOMES = {
  badArguments: {
    code: "landing_arguments",
    exitCode: EXIT.refused,
    text: () =>
      "Use `land --pull-request <n> --head <full sha> --review <pli_...>` with `--urgent <pli_...>` for a head that goes first, `withdraw --head <full sha>`, or `rejoin --landing <n> --cause <pli_...>`.",
  },
  reviewMissing: {
    code: "landing_review_missing",
    exitCode: EXIT.refused,
    text: () => "Name the record that approved this exact head with `--review <pli_...>`.",
  },
  urgentUnnamed: {
    code: "landing_urgent_unnamed",
    exitCode: EXIT.refused,
    text: () => "Name the record that says why this head goes first with `--urgent <pli_...>`.",
  },
  notOpen: {
    code: "landing_not_open",
    exitCode: EXIT.refused,
    text: ({ number }) =>
      `#${number} is not an open, ready pull request into ${MAIN_BRANCH}. Open it or mark it ready, then ask again.`,
  },
  headMoved: {
    code: "landing_head_moved",
    exitCode: EXIT.refused,
    text: ({ number, now }) => `#${number} is on ${now}. Ask for that head once it is approved.`,
  },
  releaseUntagged: {
    code: "landing_release_untagged",
    exitCode: EXIT.refused,
    text: ({ number, head }) =>
      `No release tag names ${head}, so #${number} may not merge yet. Tag it from its pull request first, then ask again.`,
  },
  notApproved: {
    code: "landing_not_approved",
    exitCode: EXIT.refused,
    text: ({ head }) =>
      `No standing approval lets ${head} land. \`lervo work approved --commit ${head}\` says why. An approval given without \`--commit\` names no head and does not count. Ask a reviewer to approve this exact head with \`--commit\`, then ask again.`,
  },
  reviewMismatch: {
    code: "landing_review_mismatch",
    exitCode: EXIT.refused,
    text: ({ head, review, records }) =>
      `${review} does not approve ${head}. Ask again with a record that does: ${records.join(", ")}.`,
  },
  approvalUnread: {
    code: "landing_approval_unread",
    exitCode: EXIT.refused,
    text: ({ head, cause }) =>
      `Lervo could not say whether ${head} is approved (${cause}). \`work_usage\` means that the installed CLI is too old to know \`lervo work approved\`. Ask again once that command answers.`,
  },
  landed: {
    code: "landing_landed",
    exitCode: EXIT.done,
    text: ({ number }) => `#${number} is on ${MAIN_BRANCH}.`,
  },
  leftQueue: {
    code: "landing_left_queue",
    exitCode: EXIT.leftQueue,
    text: ({ head, reason }) => reason ?? `No request is on ${head}. Ask again.`,
  },
  headReplaced: {
    code: "landing_head_replaced",
    exitCode: EXIT.headReplaced,
    text: ({ number }) =>
      `#${number} closed or moved on. Ask again for the new head once it is approved.`,
  },
  notMerged: {
    code: "landing_not_merged",
    exitCode: EXIT.notMerged,
    text: ({ landing, times }) =>
      `#${landing} could merge at the last ${times} looks and is still open. The request stays in the queue. Read the newest run of the Landing workflow for the reason, then ask again.`,
  },
  stepsFail: {
    code: "landing_steps_fail",
    exitCode: EXIT.stepsFail,
    text: ({ runUrl }) =>
      `The last landing steps all failed, so the queue stands still. The request stays in it. Read ${runUrl} , repair the cause, then ask again.`,
  },
  setAside: {
    code: "landing_set_aside",
    exitCode: EXIT.setAside,
    text: ({ end, link }) =>
      `${end} Failed run: ${link} . The head stays in the queue, because ${MAIN_BRANCH} may be the cause. If it is not, push a fix and ask for the new head. To wait for the verdict on ${MAIN_BRANCH}, ask for this head again.`,
  },
  causeMissing: {
    code: "landing_cause_missing",
    exitCode: EXIT.refused,
    text: () =>
      "Name the record that shows why no head of this landing caused its failure with `--cause <pli_...>`.",
  },
  notFailed: {
    code: "landing_not_failed",
    exitCode: EXIT.refused,
    text: ({ landing }) => `#${landing} is not a landing that closed without merging.`,
  },
  nothingHeldBack: {
    code: "landing_nothing_held_back",
    exitCode: EXIT.refused,
    text: ({ landing }) =>
      `No head waits in a smaller group, or for ${MAIN_BRANCH}, because of #${landing}. A head that left the queue is asked for again with \`land\`.`,
  },
  rejoined: {
    code: "landing_rejoined",
    exitCode: EXIT.done,
    text: ({ landing, cause, freed }) =>
      `${freed.map(({ number }) => `#${number}`).join(", ")} can land together again. \`${cause}\` says why #${landing} failed without them as the cause.`,
  },
  codeUnread: {
    code: "landing_code_unread",
    exitCode: EXIT.codeUnread,
    text: ({ cause, asked }) =>
      `Lervo could not read the landing code of ${MAIN_BRANCH}. ${cause}. ${asked ? "The request stays in the queue. " : ""}Check the connection to GitHub, then run the command again.`,
  },
  driverUnready: {
    code: "landing_driver_unready",
    exitCode: EXIT.codeUnread,
    text: ({ cause, asked }) =>
      `Lervo could not start the landing code of ${MAIN_BRANCH}. ${cause}. ${asked ? "The request stays in the queue. " : ""}Check \`gh auth status\` and the connection to GitHub, then run the command again.`,
  },
  withdrawn: {
    code: "landing_withdrawn",
    exitCode: EXIT.done,
    text: ({ head }) => `${head} left the queue.`,
  },
};

/** How the checks of a head ended that asked to land before it passed. */
const ENDED_WITHOUT_PASS = {
  checksFailed: () => "Code quality failed",
  jobTimedOut: ({ job }) => `"${job}" ran out of time`,
  requiredCheckFailed: ({ name }) => `"${name}" failed`,
  checksStopped: () => `Code quality stopped ${RUN_ATTEMPTS_LIMIT} times`,
  checksSilent: () => `no check moved for ${SILENCE_LIMIT_HOURS} hours`,
};

/** The code of a head whose merge needs workflow text that only a person's login may write. */
export const LEFT_FOR_WORKFLOW_TEXT = "landing_workflow_text";

/** Why a head left the queue, as its commit status says it. */
const LEFT_QUEUE = {
  withdrawn: () => `${OUTCOMES.withdrawn.code}: ask again to land this head.`,
  checksFailed: ({ runUrl }) =>
    `landing_checks_failed: failed alone on ${MAIN_BRANCH}. Fix it and ask again. ${runUrl}`,
  jobTimedOut: ({ runId, job }) =>
    `landing_job_timed_out: "${job}" ran out of time in run ${runId}. Read the job, then ask again.`,
  requiredCheckFailed: ({ number, name }) =>
    `landing_required_check_failed: "${name}" failed alone in #${number}. Fix it and ask again.`,
  checksStopped: ({ runUrl }) =>
    `landing_checks_stopped: stopped ${RUN_ATTEMPTS_LIMIT} times without a verdict. Ask again. ${runUrl}`,
  checksSilent: () =>
    `landing_checks_silent: no check of its landing moved for ${SILENCE_LIMIT_HOURS} hours. Read the Landing runs, then ask again.`,
  headNotPassed: ({ reason, values }) =>
    `landing_head_not_passed: ${ENDED_WITHOUT_PASS[reason](values)} on this head. Read its checks, then ask again.`,
  mergeRefused: ({ number, status }) =>
    `landing_merge_refused: GitHub does not merge #${number}, which passed (HTTP ${status}). Read its Landing run.`,
  mainUnverified: ({ runId }) =>
    `landing_main_unverified: run ${runId} failed, and no run says whether ${MAIN_BRANCH} was the cause. Ask again.`,
  joinRefused: ({ status }) =>
    `landing_join_refused: GitHub did not merge this head (HTTP ${status}). Check it and the scopes of \`gh\`, then ask again.`,
  workflowText: () =>
    `${LEFT_FOR_WORKFLOW_TEXT}: the merge needs a login that may write workflow files. Ask again with \`land\`, which makes it.`,
  mergeChanged: () =>
    `landing_merge_changed: GitHub did not keep Git's merge of this head as it is. Merge ${MAIN_BRANCH} into it, then ask again.`,
  releaseUntagged: () =>
    `${OUTCOMES.releaseUntagged.code}: no release tag names this head. Tag it first, then ask again.`,
  releaseConflicts: () =>
    `landing_release_conflicts: merge ${MAIN_BRANCH} into it, then merge it by hand when no landing is open.`,
  conflictsWithHead: ({ number }) =>
    `landing_conflicts_with_head: conflicts with ${number === undefined ? "heads" : `#${number}`} now landing. Merge ${number === undefined ? "them" : "it"} into this one, or wait for ${MAIN_BRANCH}, then ask again.`,
  conflictsWithMain: () =>
    `landing_conflicts_with_main: merge ${MAIN_BRANCH} into the pull request, then ask again.`,
};

/** The outcome `name` as `landing.mjs` reports it. */
export function landingOutcome(name, values = {}) {
  const { code, exitCode, text } = OUTCOMES[name];
  return { code, exitCode, text: text(values) };
}

/** The status description of a head that left the queue for the reason `name`. */
export const leftQueueDescription = (name, values = {}) => LEFT_QUEUE[name](values);

/** The cause of an unread approval when the CLI answered, but not with a verdict on the commit. */
export const APPROVAL_ANSWER_INCOMPLETE = "its answer does not name this commit and a verdict";

const APPROVAL_UNKNOWN = {
  maker: (head) =>
    `landing_maker_unknown: no record says who made ${head}, so its approval may be its maker's own.`,
  work: (head) =>
    `landing_work_unknown: no record names the work of ${head}, so a problem about an earlier commit of it was not read.`,
};

/** The log line of what the records do not say about an approved head: its `maker` or `work`. */
export const approvalUnknownLine = (what, head) => APPROVAL_UNKNOWN[what](head);

/** The log line of one step the queue took. */
export const stepLine = ({ step, landing }) =>
  `landing_step ${step}${landing ? ` #${landing}` : ""}`;

/** The log line of a head that Git could not join to a landing that others opened. */
export const headWaitsLine = ({ number, cause }) =>
  `landing_head_waits: #${number} is not in this landing. ${cause}. The next landing tries it again.`;

/** The log line of a merge that GitHub refused although the checks of the landing allow it. */
export const mergeRefusedLine = ({ landing, cause }) =>
  `landing_merge_refused: GitHub did not merge #${landing}. ${cause}`;

const ownMergeCause = ({ refusal, mergeState }) => {
  if (refusal) return refusal;
  return mergeState === CONFLICTING
    ? "GitHub calls it a conflict"
    : `Its merge state is ${mergeState}`;
};

/**
 * The log line of a verified head whose own pull request GitHub does not merge: what GitHub answered
 * as its `refusal`, or the `mergeState` that kept the landing from asking.
 */
export const ownMergeRefusedLine = ({ number, ...why }) =>
  `landing_own_merge_refused: #${number} passed, but GitHub does not merge it. ${ownMergeCause(why)}. The landing opens a pull request of its own.`;

/** The log line of a look at the queue: its open `landing` and how many heads are `waiting`. */
export const waitsLine = ({ landing, waiting }) =>
  `landing_waits: ${landing ? `#${landing} is being verified` : "no landing is open"}, ${waiting} asked for.`;

/** The log line of a look at a release that waits for the open `landing`, or for GitHub to allow it. */
export const releaseWaitsLine = ({ number, landing, mergeState }) =>
  `landing_release_waits: #${number} merges ${landing ? `when #${landing} has ended` : "at the next step"}. Its merge state is ${mergeState}.`;

/** The log line of merged workflow text that `land` put on `branch`, after which it asked again. */
export const workflowTextLine = ({ number, branch }) =>
  `${LEFT_FOR_WORKFLOW_TEXT}: merged #${number} on ${branch} for the landing step, and asked again.`;

/** The log line of a look GitHub did not answer. */
export const failedLookLine = (cause) =>
  `landing_look_failed: ${cause}. The next look tries again.`;
