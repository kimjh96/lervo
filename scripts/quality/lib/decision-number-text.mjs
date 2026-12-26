// What the decision-number commands say (ADR-0999): the code first, what is wrong, the next step.

const TAKE = 'node scripts/quality/take-decision-number.mjs "<title>"';
const WHERE = {
  branch: "on this branch",
  default_branch: "on the default branch",
  claim: "in this clone's claims",
  pushed_branch: "on a pushed branch",
};

export const titleMissingText = `decision_title_missing: a number is taken for one record. Name it: ${TAKE}\n`;

export const titleUnusableText =
  "decision_title_unusable: the title has no letter a-z or digit to name a file by. Give the record's English title.";

export const numbersSpentText = (highest) =>
  `decision_numbers_spent: a record's number has four digits, and ${highest} is taken. Widen the number in the record names first.`;

export const checkRangeMissingText =
  "decision_check_range_missing: the check needs to know what to compare. Give --base, --head, --remote, and --default-branch.\n";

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
