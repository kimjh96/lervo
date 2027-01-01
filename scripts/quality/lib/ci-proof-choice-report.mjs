// What a choice by proofs says to people and to later steps (ADR-1211).

const CHOICE_CONTRACT = "lervo-ci-proof-choice-v1";
/** The file of one choice, in the artifact of the same run. */
export const CHOICE_FILE = "choice.json";
/** The file of the failed tests it called proven, in an artifact of its own. */
export const MISSES_FILE = "misses.json";
/** How many missed files a report names. */
const LISTED_MISSES = 20;
const MS = 1_000;

/** Whether the plan of today runs `file`. `units`: its units and test files, or `null` for all. */
const selectedBy = (units) => (file) =>
  units === null || units.some((unit) => file === unit || file.startsWith(`${unit}/`));

/**
 * The record of one choice: which files are proven and by which run, why the others are not, and how
 * that compares with what the run does test. Times are the placement profile's, in seconds.
 */
export function choiceRecord({ tested, sets, files, choice, units, profile }) {
  const count = (chosen) => ({
    files: chosen.length,
    seconds: Math.round(
      chosen.reduce((sum, file) => sum + (profile.weights[file] ?? profile.defaultWeight), 0) / MS,
    ),
  });
  const reasons = {};
  for (const { reason } of choice.unproven.values()) reasons[reason] = (reasons[reason] ?? 0) + 1;
  return {
    contract: CHOICE_CONTRACT,
    ...tested,
    sets: sets.map(({ place, run }) => ({ place, run })),
    all: count(files),
    selected: count(files.filter(selectedBy(units))),
    unproven: count([...choice.unproven.keys()]),
    reasons,
    proven: [...choice.proven],
    causes: [...choice.unproven].map(([file, { reason, detail }]) => [file, reason, detail]),
  };
}

export function readChoice(text) {
  const choice = JSON.parse(text);
  if (choice.contract !== CHOICE_CONTRACT)
    throw new Error(`ci_proof_choice_contract: ${choice.contract}`);
  return choice;
}

const counted = ({ files, seconds }) => `${files} files, ${seconds} s`;

export function choiceMarkdown({ sets, all, selected, unproven, reasons }) {
  const from = sets.map(({ place, run }) => `${place} ${run}`).join(", ") || "none";
  const why = Object.entries(reasons)
    .toSorted(([, left], [, right]) => right - left)
    .map(([reason, files]) => `${reason} ${files}`)
    .join(", ");
  return [
    "### Tests without a proof (ADR-1211)",
    "",
    "This is a report. The choice changes nothing in this run.",
    "",
    `- Every test: ${counted(all)}`,
    `- This run's selection: ${counted(selected)}`,
    `- Without a proof: ${counted(unproven)}${why && ` (${why})`}`,
    `- Proof sets: ${from}`,
    "",
  ].join("\n");
}

/** The failed files that the choice called proven: `[{ file, run }]`. */
export const missesOf = (choice, failedFiles) =>
  choice.proven.filter(([file]) => failedFiles.has(file)).map(([file, run]) => ({ file, run }));

export const missesMarkdown = (misses) =>
  [
    "### Failed although proven (ADR-1211)",
    "",
    `${misses.length} test files failed here, and a proof said that they still pass:`,
    "",
    ...misses.slice(0, LISTED_MISSES).map(({ file, run }) => `- \`${file}\`, proven by run ${run}`),
    ...(misses.length > LISTED_MISSES ? [`- and ${misses.length - LISTED_MISSES} more`] : []),
    "",
  ].join("\n");
