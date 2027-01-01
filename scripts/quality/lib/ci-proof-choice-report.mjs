// What a choice by proofs says to people and to later steps (ADR-1211).

const CHOICE_CONTRACT = "lervo-ci-proof-choice-v1";
const MISSES_CONTRACT = "lervo-ci-proof-misses-v1";
/** The file of one choice, in the artifact of the same run. */
export const CHOICE_FILE = "choice.json";
/** The older proofs that hold, beside the choice: a proof set for the one this run leaves. */
export const CARRIED_FILE = "carried.json.gz";
/** The file of the failed tests it called proven, in an artifact of its own. */
export const MISSES_FILE = "misses.json";
export const MISSES_ARTIFACT = "lervo-ci-proof-misses";
/** How many missed files a report names. */
const LISTED_MISSES = 20;
const MS = 1_000;
/**
 * How much test time one shard takes before another is started, by the placement profile. Two workers
 * share it, and recording makes it longer; each shard also spends over a minute on its set-up.
 */
const SHARD_SECONDS = 600;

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
    proven: [...choice.proven].map(([file, { run }]) => [file, run]),
    causes: [...choice.unproven].map(([file, { reason, detail }]) => [file, reason, detail]),
  };
}

export function readChoice(text) {
  const choice = JSON.parse(text);
  if (choice.contract !== CHOICE_CONTRACT)
    throw new Error(`ci_proof_choice_contract: ${choice.contract}`);
  return choice;
}

/** The files that `choice` calls proven for `tree`. Another tree needs a choice of its own. */
export function provenFor({ tree, proven }, testedTree) {
  if (tree !== testedTree)
    throw new Error(
      `ci_proof_choice_tree: the choice is for the tree ${tree} and this is ${testedTree}. Run the whole workflow again, so that it makes a new choice.`,
    );
  return new Set(proven.map(([file]) => file));
}

/** The shards, counted from 1, that run what `choice` leaves: at least one, and `most` at most. */
export function shardsOf({ unproven }, most) {
  const length = Math.min(most, Math.max(1, Math.ceil(unproven.seconds / SHARD_SECONDS)));
  return Array.from({ length }, (_, index) => index + 1);
}

const counted = ({ files, seconds }) => `${files} files, ${seconds} s`;

/** `decides`: whether the shards leave out what is proven. */
export function choiceMarkdown({ sets, all, selected, unproven, reasons }, decides) {
  const from = sets.map(({ place, run }) => `${place} ${run}`).join(", ") || "none";
  const why = Object.entries(reasons)
    .toSorted(([, left], [, right]) => right - left)
    .map(([reason, files]) => `${reason} ${files}`)
    .join(", ");
  return [
    "### Tests without a proof (ADR-1211)",
    "",
    decides
      ? "This run tests only the files without a proof."
      : "This is a report. The choice changes nothing in this run.",
    "",
    `- Every test: ${counted(all)}`,
    `- ${decides ? "What its units would have selected" : "This run's selection"}: ${counted(selected)}`,
    `- Without a proof: ${counted(unproven)}${why && ` (${why})`}`,
    `- Proof sets: ${from}`,
    "",
  ].join("\n");
}

/** The failed files that the choice called proven: `[{ file, run }]`. */
const missesOf = (choice, failedFiles) =>
  choice.proven.filter(([file]) => failedFiles.has(file)).map(([file, run]) => ({ file, run }));

/**
 * What a run with failed tests says of its misses. `complete` is `false` when a shard left no whole
 * ledger, or when no failed file has a name: then there may be misses that nobody sees. `attempt` is the
 * run's, since a later one that publishes nothing leaves the older record in place.
 */
export function missesRecord(choice, { attempt, failedFiles, everyResult }) {
  return {
    contract: MISSES_CONTRACT,
    run: choice.run,
    attempt,
    tree: choice.tree,
    complete: everyResult && failedFiles.size > 0,
    failed: failedFiles.size,
    missed: missesOf(choice, failedFiles),
  };
}

/** The record of misses in `text`; it throws for anything else. */
export function readMisses(text) {
  const misses = JSON.parse(text);
  if (misses.contract !== MISSES_CONTRACT)
    throw new Error(`ci_proof_misses_contract: ${misses.contract}`);
  return misses;
}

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
