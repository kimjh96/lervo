// What the decision-number commands say (ADR-0999): the code first, what is wrong, the next step.

const TAKE = 'node scripts/quality/take-decision-number.mjs "<title>"';
const WHERE = {
  branch: "on this branch",
  default_branch: "on the default branch",
  claim: "in this clone's claims",
  pushed_branch: "on a pushed branch",
};

export const titleMissingText = `decision_title_missing: a number is taken for one record. Name it: ${TAKE}\n`;

export const fetchFailedText = (remote, branch) =>
  `decision_number_base_stale: could not fetch ${remote}'s ${branch}. Numbers it took since the last fetch are unknown; the push checks again.\n`;

export const refusedText = (refused) =>
  [
    "decision_number_taken: another decision record has this number.",
    ...refused.map(
      ({ record, holder, where }) =>
        `  ${record.path}: ${record.number} is "${holder}" ${WHERE[where]}.`,
    ),
    `Take a free number with \`${TAKE}\`, rename the record, and update what cites it.\n`,
  ].join("\n");
