// Which of the paths a newer `main` changed can turn the verification of one pull request red. A push
// to `main` holds the open pull requests it reaches (ADR-0786), and a rerun after a recorded pass
// verifies only what reaches its head (ADR-1035), so both read the rule here.
import { adeInput } from "./ci-ade-scope.mjs";

/** Folders whose every file takes part in each pull request's verification: CI checks, workflows. */
const SHARED_FOLDERS = ["scripts/quality/", ".github/workflows/"];

/**
 * Whether a change to `path` can turn any pull request's verification red, whatever that pull
 * request changed: a repository root file other than Markdown (package manifests, the lockfile,
 * lint, format and TypeScript settings), the CI checks in `scripts/quality/`, or a workflow.
 */
export function sharedInput(path) {
  if (!path.includes("/")) return !path.endsWith(".md");
  return SHARED_FOLDERS.some((folder) => path.startsWith(folder));
}

/** Whether two paths are the same, or one is a folder above the other. */
function pathsMeet(left, right) {
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}

/**
 * How the paths `main` changed reach one pull request, as a function of that pull request's own
 * `files` and list `entries`:
 *
 * - `everywhere`: the changed shared inputs, which reach every pull request. A list in `listed`
 *   changed only in entries that each name one path, so it is not among them (ADR-0889).
 * - `samePaths`: the pull request's files that `main` changed too. A list both sides changed is no
 *   shared path by itself: `entries` maps it to the paths whose entries the pull request changed,
 *   and it counts only when one of them meets a path `main` changed or changed the entry of. A list
 *   missing from `entries` counts as shared.
 * - `listedPaths`: the pull request's files whose list entry `main` changed.
 * - `ade`: the ADE inputs `main` changed, when the pull request changes one too. The ADE's checks and
 *   WebKit suites read the whole ADE, so they share no file and can still fail (ADR-0800).
 *   The paths in `released` are an ADE release and nothing else, which changes no behavior, so they
 *   are not among them and reach only a pull request that changes one of them (ADR-1086).
 */
export function mainReach({ changed, listed = new Map(), released = [] }) {
  const touched = new Set(changed);
  const everywhere = changed.filter((path) => sharedInput(path) && !listed.has(path));
  const adeChanges = changed.filter((path) => adeInput(path) && !released.includes(path));
  const named = [...new Set([...listed.values()].flat())];
  const reached = [...named, ...touched].filter((path) => !listed.has(path));
  const shared = (path, entries) =>
    touched.has(path) &&
    (!listed.has(path) ||
      (entries?.get(path)?.some((own) => reached.some((other) => pathsMeet(own, other))) ?? true));
  return ({ files, entries }) => ({
    everywhere,
    samePaths: files.filter((path) => shared(path, entries)),
    listedPaths: files.filter((path) =>
      named.some((entry) => path === entry || path.startsWith(`${entry}/`)),
    ),
    ade: files.some(adeInput) ? adeChanges : [],
  });
}
