// What the pre-push check runs (ADR-0704): the fast checks of CI's "ESLint and Prettier" job,
// limited to what the pushed branch changed where a check can be limited. Pure: Git and processes
// stay with the caller.

import { ADE_RELEASE_CHECKER } from "./ci-ade-scope.mjs";
import { holdsCoreWording } from "./inline-wording.mjs";

const ZERO_SHA = /^0+$/u;

/**
 * Paths whose change can alter every file's lint result, so ESLint runs whole. Prettier decides its
 * own (`run-prettier.mjs --base`).
 */
const LINT_INPUTS = new Set([
  "package.json",
  "pnpm-lock.yaml",
  "eslint.config.js",
  "eslint-suppressions.json",
]);
/** ESLint's own rule modules and every TypeScript project its typed rules read. */
const LINT_INPUT_PATTERN =
  /(?:^scripts\/quality\/lib\/eslint-[^/]*\.mjs$|(?:^|\/)tsconfig[^/]*\.json$)/u;
const isLintInput = (path) => LINT_INPUTS.has(path) || LINT_INPUT_PATTERN.test(path);

/**
 * What `check-ade-release.mjs` reads (ADR-0615): the ADE's intents and release notes, every file that
 * carries its version, and the checker with every release module. CI runs it in Code quality's "ADE
 * checks" job (ADR-0800); this hook reports a bad intent or module before the push.
 */
const ADE_RELEASE_INPUT =
  /^(?:\.changes\/ade\/|apps\/ade\/(?:.*\/)?(?:package\.json|Cargo\.toml|Cargo\.lock|tauri\.conf\.json)$)/u;
const isAdeReleaseInput = (path) => ADE_RELEASE_INPUT.test(path) || ADE_RELEASE_CHECKER.test(path);

/** The decision records; a changed one that is still there may be new and need its number checked. */
const DECISION_RECORD = /^docs\/decisions\/.*\.md$/u;

const LINTED = /\.(?:[cm]?js|[cm]?ts|jsx|tsx)$/u;
// No ESLint cache: it reuses a file's result while that file and the config are unchanged, but the
// typed ADR-0608 rule reads the types of every file it imports, so a cached verdict can outlive
// the change that would alter it. Only the changed files are linted, so the cache saved seconds.

/**
 * Git's pre-push input, one `<local ref> <local sha> <remote ref> <remote sha>` line per ref. A
 * deletion pushes no commits and is left out.
 */
export function parsePushedRefs(input) {
  const refs = [];
  for (const line of input.split("\n")) {
    if (line.trim() === "") continue;
    const [localRef, localSha, remoteRef, remoteSha] = line.trim().split(/\s+/u);
    if (localRef === undefined || localSha === undefined || remoteRef === undefined)
      throw new Error(`Git gave an unreadable pre-push line: ${line}`);
    if (ZERO_SHA.test(localSha)) continue;
    refs.push({ localRef, localSha, remoteRef, remoteSha: remoteSha ?? "" });
  }
  return refs;
}

/** A branch push is checked; a tag points at commits a branch already carried. */
export function isBranchPush(ref) {
  return ref.remoteRef.startsWith("refs/heads/");
}

/**
 * The checks for one pushed branch whose change since `base` is `changedPaths`, each a command
 * with an id. `existing` says whether a changed path is still a file in the worktree, and
 * `defaultBranch` names the remote and its default branch as a remote-tracking ref.
 */
export function planPrePushChecks({ base, head, changedPaths, existing, defaultBranch }) {
  const whole = changedPaths.some(isLintInput);
  const linted = changedPaths.filter((path) => LINTED.test(path) && existing(path));
  const onlyMarkdown =
    changedPaths.length > 0 && changedPaths.every((path) => path.endsWith(".md"));
  // A branch with no commits beyond its base has none to lint, and commitlint refuses that range.
  const checks =
    base === head
      ? []
      : [
          {
            id: "commit-lint",
            command: ["pnpm", "exec", "commitlint", "--from", base, "--to", head],
          },
        ];
  if (whole) checks.push({ id: "eslint", command: ["pnpm", "exec", "eslint", "."] });
  else if (linted.length > 0)
    checks.push({
      id: "eslint",
      command: ["pnpm", "exec", "eslint", "--no-warn-ignored", "--", ...linted],
    });
  checks.push(
    {
      id: "prettier",
      command: ["node", "scripts/quality/run-prettier.mjs", "--check", "--base", base],
    },
    { id: "code-convention", command: ["pnpm", "run", "--silent", "code-convention:check"] },
    { id: "repository-scripts", command: ["pnpm", "run", "--silent", "repository-scripts:check"] },
    { id: "architecture", command: ["pnpm", "run", "--silent", "architecture:check"] },
  );
  if (!onlyMarkdown)
    checks.push({ id: "typecheck", command: ["pnpm", "run", "--silent", "typecheck"] });
  if (changedPaths.some(isAdeReleaseInput))
    checks.push({
      id: "ade-release",
      command: ["node", "scripts/release/commands/check-ade-release.mjs"],
    });
  if (changedPaths.some((path) => DECISION_RECORD.test(path) && existing(path)))
    checks.push({
      id: "decision-number",
      command: [
        "node",
        "scripts/quality/check-decision-numbers.mjs",
        ...["--base", base, "--head", head],
        ...["--remote", defaultBranch.remote, "--default-branch", defaultBranch.tracking],
      ],
    });
  if (changedPaths.some(holdsCoreWording))
    checks.push({
      id: "inline-wording",
      command: ["node", "scripts/quality/check-inline-wording.mjs", "--base", base, "--head", head],
    });
  checks.push(
    { id: "docs", command: ["pnpm", "run", "--silent", "docs:check"] },
    { id: "brand", command: ["pnpm", "run", "--silent", "brand:check"] },
    {
      id: "natural-language",
      command: ["pnpm", "run", "--silent", "evaluation:natural-language:check"],
    },
    {
      id: "release-completion",
      command: ["pnpm", "run", "--silent", "release:completion:check", "--base", base],
    },
    {
      id: "ade-release-intent",
      command: ["pnpm", "run", "--silent", "release:ade:intent:check", "--base", base],
    },
  );
  return checks;
}
