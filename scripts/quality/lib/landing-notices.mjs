// What the landing queue tells a requester (ADR-1047): each outcome's fixed code first, then what
// happened and what to do next. Outcomes also carry the exit code of `landing.mjs`.
import { MAIN_BRANCH } from "./ci-main-moved.mjs";

/** The exit codes of `landing.mjs`. */
const EXIT = { done: 0, refused: 2, leftQueue: 3, headReplaced: 4 };

const OUTCOMES = {
  badArguments: {
    code: "landing_arguments",
    exitCode: EXIT.refused,
    text: () =>
      "Use `land --pull-request <n> --head <full sha> --review <pli_...>` or `withdraw --head <full sha>`.",
  },
  reviewMissing: {
    code: "landing_review_missing",
    exitCode: EXIT.refused,
    text: () => "Name the record that approved this exact head with `--review <pli_...>`.",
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
  notPassed: {
    code: "landing_not_passed",
    exitCode: EXIT.refused,
    text: ({ head }) => `Code quality has not passed on ${head} yet. Ask again once it has.`,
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
  withdrawn: {
    code: "landing_withdrawn",
    exitCode: EXIT.done,
    text: ({ head }) => `${head} left the queue.`,
  },
};

/** Why a head left the queue, as its commit status says it. */
const LEFT_QUEUE = {
  withdrawn: () => `${OUTCOMES.withdrawn.code}: ask again to land this head.`,
  checksFailed: ({ number, runUrl }) =>
    `landing_checks_failed: failed alone in #${number}. Fix it and ask again. ${runUrl}`,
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

/** The log line of one step the queue took. */
export const stepLine = ({ step, landing }) =>
  `landing_step ${step}${landing ? ` #${landing}` : ""}`;

/** The log line of a step GitHub did not let through. */
export const failedStepLine = (cause) =>
  `landing_step_failed: ${cause}. The next step tries again.`;
