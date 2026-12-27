// What a rerun verifies when an earlier attempt of the same run passed on an older `main`: only
// what the newer `main` can have changed for that pull request (ADR-1035).
import { ADE_UNITS, adeInput, adeVerificationRequired } from "./ci-ade-scope.mjs";
import { mainReach } from "./ci-main-reach.mjs";
import { testCode, usersOf } from "./ci-script-users.mjs";
import {
  ALWAYS_SELECTED,
  packageOrScriptsUnit,
  selectCiTests,
  testToolchain,
  validTestFile,
} from "./ci-test-selection.mjs";

/** The `testSelectionReason` of a rerun narrowed to what the newer `main` reaches. */
export const MAIN_REACH = "main_reach";

/**
 * Shared inputs whose text only these units' tests read, from the test input ledgers of five `main`
 * runs of 2026-12-26 and 2026-12-27. A rerun keeps the workflow definition its run started with, so
 * a workflow `main` changed cannot change how the rerun itself runs.
 */
const SHARED_INPUT_READERS = [
  [/^\.github\/workflows\//u, ["scripts/distribution", "scripts/quality", "scripts/release"]],
  [/^eslint\.config\.js$/u, ["scripts/distribution", "scripts/quality"]],
];
const QUALITY_DIRECTORY = `${ALWAYS_SELECTED[0]}/`;

/**
 * What the changed `scripts/quality/` files reach through the code that names them, followed inside
 * the directory: `everyTest` when the test toolchain uses one, the `units` outside it whose tests
 * use one (a test file by itself, a test helper's whole unit), and the other `paths` outside it
 * that do, which count as changed. The planner is followed like any other check: it decides which
 * tests run, not what they answer.
 */
function followChecks(changed, fileUsers) {
  const units = new Set();
  const paths = new Set();
  const seen = new Set(changed);
  const pending = [...changed];
  while (pending.length > 0) {
    const path = pending.pop();
    if (testToolchain(path)) return { everyTest: true, units, paths };
    // Tests of the directory always run, and nothing outside it loads them.
    if (testCode(path)) continue;
    for (const user of usersOf(path, fileUsers)) {
      if (seen.has(user)) continue;
      seen.add(user);
      if (user.startsWith(QUALITY_DIRECTORY)) pending.push(user);
      else if (validTestFile(user)) units.add(user);
      else if (testCode(user)) units.add(packageOrScriptsUnit(user));
      else paths.add(user);
    }
  }
  return { everyTest: false, units, paths };
}

/**
 * The test units the reached `paths` can change, or null when that is every test. With `ade`, `main`
 * and the pull request both changed the ADE, whose own tests read all of it (ADR-0800); the units
 * that only depend on what `main` changed there answer as they did on `main`.
 */
function reachedUnits({ paths, ade, workspace, fileUsers }) {
  const checks = paths.filter((path) => path.startsWith(QUALITY_DIRECTORY));
  const followed = followChecks(checks, fileUsers);
  if (followed.everyTest) return null;
  const units = new Set([...ALWAYS_SELECTED, ...followed.units, ...(ade ? ADE_UNITS : [])]);
  const changed = [];
  for (const path of [
    ...paths.filter((candidate) => !checks.includes(candidate)),
    ...followed.paths,
  ]) {
    const readers = SHARED_INPUT_READERS.find(([pattern]) => pattern.test(path))?.[1];
    if (readers) for (const unit of readers) units.add(unit);
    else changed.push(path);
  }
  if (changed.length === 0) return units;
  const selection = selectCiTests({ eventName: "pull_request", paths: changed, workspace });
  if (selection.testSelection !== "affected") return null;
  for (const unit of selection.testUnits) units.add(unit);
  return units;
}

/**
 * The scope of a rerun whose head already passed. `ownPaths` are the paths the pull request changes
 * on the new `main`, `mainPaths` those `main` changed since the base that pass was tested on, and
 * `own` the pull request's own test selection. The rerun runs the tests both select, always with
 * `scripts/quality`, which every selection holds, and the ADE jobs only when the pull request needs them and `main` changed
 * something they read. When what `main` changed can reach every test, the own selection stays.
 *
 * `workspace` is `readCiTestWorkspace` and `fileUsers` `readFileUsers` for the tested merge.
 */
export function rerunScope({ ownPaths, mainPaths, own, workspace, fileUsers }) {
  const { everywhere, samePaths, ade } = mainReach({ changed: mainPaths })({ files: ownPaths });
  const paths = [...new Set([...everywhere, ...samePaths])];
  const eventName = "pull_request";
  return {
    ade:
      adeVerificationRequired({ eventName, paths: ownPaths }) &&
      adeVerificationRequired({ eventName, paths: [...paths, ...mainPaths.filter(adeInput)] }),
    selection: narrowed(own, reachedUnits({ paths, ade: ade.length > 0, workspace, fileUsers })),
  };
}

/** Whether running `unit` runs `other`: the same unit or test file, or a test file inside it. */
function covers(unit, other) {
  return other === unit || other.startsWith(`${unit}/`);
}

function narrowed(own, reached) {
  if (reached === null || own.testSelection === "none") return own;
  const reach = [...reached];
  const both =
    own.testSelection === "full"
      ? reach
      : [
          ...own.testUnits.filter((unit) => reach.some((other) => covers(other, unit))),
          ...reach.filter((unit) => own.testUnits.some((other) => covers(other, unit))),
        ];
  const units = [...new Set(both)];
  return {
    testSelection: "affected",
    testUnits: units
      .filter((unit) => !units.some((other) => other !== unit && covers(other, unit)))
      .sort(),
    testSelectionReason: MAIN_REACH,
  };
}
