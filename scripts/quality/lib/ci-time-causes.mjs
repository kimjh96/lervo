// Which pull requests came with a growth (ADR-1224). Git names them, and a run's ledger says which
// files a test reads, so a cause is named only as far as those two show it.
import { adeInput } from "./ci-ade-scope.mjs";
import { sharedInput } from "./ci-main-reach.mjs";
import { mergesItself } from "./landing-queue.mjs";

const [FIELD, RECORD] = ["\u001F", "\u001E"];
const MERGE_SUBJECT = /^Merge pull request #(\d+) from (.+)$/u;

const TRAILER = /^[\w-]+-by: /iu;
const lines = (text) => text.split("\n").filter(Boolean);

/**
 * The paths that the branch merged by `commit` changed itself. What it took over from `main` came
 * with other pull requests; a branch of nothing but merges is read as a whole.
 */
function ownPaths(git, commit) {
  const range = `${commit}^1..${commit}^2`;
  const own = lines(
    git(["log", "--first-parent", "--no-merges", "--name-only", "--format=", range]),
  );
  return own.length > 0
    ? [...new Set(own)]
    : lines(git(["diff", "--name-only", `${commit}^1`, commit]));
}

/**
 * The pull requests merged after `from` up to `to`, newest first: `{ number, branch, title, paths }`.
 * Landings, releases, and reverts of the main guard only carry others. GitHub writes `owner` before a
 * branch and a landing does not, where the first part of the name is whose branch it is.
 */
export function mergedBetween({ ask: git, owner }, from, to) {
  const text = git([
    "log",
    "--merges",
    `--format=%H${FIELD}%s${FIELD}%b${RECORD}`,
    `${from}..${to}`,
  ]);
  return text
    .split(RECORD)
    .map((record) => record.trim().split(FIELD))
    .flatMap(([commit, subject = "", body = ""]) => {
      const [, number, source = ""] = MERGE_SUBJECT.exec(subject) ?? [];
      const branch = source.startsWith(`${owner}/`) ? source.slice(owner.length + 1) : source;
      if (number === undefined || mergesItself(branch)) return [];
      const [title = ""] = lines(body).filter((line) => !TRAILER.test(line));
      return [{ number: Number(number), branch, title, paths: ownPaths(git, commit) }];
    });
}

const named = ({ number, branch, title }, why) => ({ number, branch, title, why });

/**
 * Who slowed `file`, among `merged`: those that changed the test, else those that changed what it
 * reads, else all of them. `inputs` are the paths that the newest run's ledger names for it.
 */
export function causesOfFile(merged, file, inputs) {
  const own = merged.filter(({ paths }) => paths.includes(file));
  if (own.length > 0) return own.map((one) => named(one, "changed the test"));
  const read = new Set(inputs);
  const reading = merged.filter(({ paths }) => paths.some((path) => read.has(path)));
  if (reading.length > 0) return reading.map((one) => named(one, "changed a file it reads"));
  return merged.map((one) => named(one, "came in between"));
}

/** The jobs of the window app only read what its scope names; every other job reads every path. */
const ADE_JOB = /^ADE /u;

/**
 * Who made the job `family` slower, among `merged`: those that changed what every check runs with or,
 * for a job of the window app, the app. A job that reads every path grows with any of them, so when
 * none changed what it runs with, all of them are named.
 */
export function causesOfJob(merged, family) {
  const reaches = ADE_JOB.test(family) ? adeInput : sharedInput;
  const reaching = merged.filter(({ paths }) => paths.some(reaches));
  return reaching.length > 0
    ? reaching.map((one) => named(one, "changed what the job runs, where its time changed most"))
    : merged.map((one) => named(one, "came in where its time changed most"));
}

/** Who made every file slower, among `merged`: those that changed what every test runs with. */
export const causesOfPace = (merged) =>
  merged
    .filter(({ paths }) => paths.some(sharedInput))
    .map((one) => named(one, "changed what every test runs with"));

/**
 * Whose files the suite grew by, largest first. A grown file belongs to the newest pull request that
 * changed it. `unnamedMs` is the growth of the files that none of them changed.
 */
export function causesOfSuite(merged, before, after) {
  const shares = new Map();
  let unnamedMs = 0;
  for (const [file, time] of Object.entries(after)) {
    const grownMs = time - (before[file] ?? 0);
    const by = merged.find(({ paths }) => paths.includes(file));
    if (by === undefined) unnamedMs += grownMs;
    else shares.set(by, (shares.get(by) ?? 0) + grownMs);
  }
  const causes = [...shares]
    .filter(([, grownMs]) => grownMs > 0)
    .toSorted(([, left], [, right]) => right - left)
    .map(([one, grownMs]) => ({ ...named(one, "its test files take longer"), grownMs }));
  return { causes, unnamedMs };
}
