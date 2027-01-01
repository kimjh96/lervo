// Which changes the ADE jobs of Code quality verify (ADR-0800). The ADE checks ran in their own
// path-filtered workflow that `main` did not require, so on 2026-12-08 #1421 merged on an ADE pass
// from before #1464 and #1541 added the checks it broke. Code quality's plan reads this to run the
// ADE jobs inside the required check, and a push to `main` reads it to hold the ADE pull requests
// it can turn red.
import { ADE_SPECIFICATION } from "./ci-test-selection.mjs";

/** The ADE's release notes and intents (ADR-0615). */
export const ADE_RELEASE_INPUTS = ".changes/ade/";

/** The directories whose files the ADE build, checks, and WebKit suites read. */
export const ADE_INPUT_DIRECTORIES = Object.freeze([
  "apps/ade/",
  ADE_RELEASE_INPUTS,
  "packages/session-host-contract/",
  "packages/design-tokens/",
  "packages/ui/",
  "packages/catalog/",
]);

/**
 * The ADE release checker the "ADE checks" job runs, with every release module, since it imports
 * five of them and a broken export fails it on import (ADR-0615), the order they put names in
 * (ADR-1178), and the version files it checks. The pre-push check reads this too.
 */
export const ADE_RELEASE_CHECKER =
  /^(?:scripts\/(?:release\/(?:lib\/[^/]+|commands\/check-ade-release)|shared\/ade-version-files)|packages\/name-order-contract\/src\/[^/]+)\.mjs$/u;

/** The scripts the ADE build runs: the compiler before `vite build`, and the mark of its output. */
const ADE_BUILD_SCRIPTS = new Set([
  "scripts/distribution/compile.mjs",
  "scripts/distribution/mark-build-output.mjs",
]);

/** What the ADE's shared Cargo target and its tests take their temporary directories from. */
const TEST_RUN_DIRECTORY = "scripts/quality/lib/test-run-directory.mjs";

/**
 * Whether `path` is a file the ADE jobs read beyond the repository's shared inputs: the ADE
 * directories, the release checker, the build scripts, the temporary directories' owner, and the ADE
 * specifications, whose motion table the ADE tests check the code against.
 */
export function adeInput(path) {
  return (
    ADE_INPUT_DIRECTORIES.some((directory) => path.startsWith(directory)) ||
    ADE_RELEASE_CHECKER.test(path) ||
    ADE_SPECIFICATION.test(path) ||
    ADE_BUILD_SCRIPTS.has(path) ||
    path === TEST_RUN_DIRECTORY
  );
}

/** The test units (ADR-0725) an affected selection names when its change reaches the ADE build. */
export const ADE_UNITS = new Set([
  "apps/ade",
  "packages/session-host-contract",
  "packages/design-tokens",
  "packages/ui",
  "packages/catalog",
]);

/**
 * The ADE inputs of the aggregate, read from the verification job's `needs`. GitHub reruns a run
 * with the definition it started with, as ADR-0786's holds do, so a run that started before
 * ADR-0800 has neither ADE job nor the plan's `ade` output. Such a run cannot verify the ADE: when
 * its plan selected every test or an ADE unit, it gets no ADE verdict to check (`legacy`), so the
 * aggregate fails it and a push runs the new definition; otherwise its change does not reach the
 * ADE build, and the ADE jobs count as skipped.
 */
export function adeVerdictInputs(jobs) {
  const plan = jobs.plan?.outputs ?? {};
  if ("ade" in jobs || "ade-browser" in jobs || "ade" in plan)
    return {
      ade: jobs.ade?.result,
      adeBrowser: jobs["ade-browser"]?.result,
      adeRequired: { true: true, false: false }[plan.ade],
    };
  const units = parseUnits(plan.testUnits);
  const reaches =
    plan.testSelection === "none"
      ? false
      : plan.testSelection !== "affected" ||
        units === null ||
        units.some((unit) => ADE_UNITS.has(unit));
  return reaches
    ? { ade: undefined, adeBrowser: undefined, adeRequired: undefined, legacy: true }
    : { ade: "skipped", adeBrowser: "skipped", adeRequired: false };
}

/** The plan's `testUnits` list, or null when it is not a list of names. */
function parseUnits(value) {
  try {
    const units = JSON.parse(value ?? "");
    return Array.isArray(units) && units.every((unit) => typeof unit === "string") ? units : null;
  } catch {
    return null;
  }
}

/**
 * The units whose tests are the ADE's own, which `pnpm ade:check` runs too. A run that verifies the
 * ADE selects them in its test shards, so its "ADE checks" job runs none of them again (ADR-1183).
 */
export const ADE_TESTED_UNITS = Object.freeze([
  "apps/ade",
  "packages/design-tokens",
  "packages/ui",
]);

/** The ADE jobs of Code quality, all of which a run needs for a verdict on the ADE. */
export const ADE_JOB_NAMES = Object.freeze([
  "ADE checks",
  "ADE layout",
  "ADE questions",
  "ADE conversation",
  "ADE live-end",
  "ADE reading",
  "ADE motion",
]);

/**
 * Whether the ADE jobs' result can change with the file at `path`: an ADE input, the workflow that
 * defines the jobs, or a repository root file other than Markdown (package manifests, the lockfile,
 * and TypeScript, lint and format settings, which the ADE build reads too).
 */
export function decidesAdeResult(path) {
  return (
    adeInput(path) ||
    path === ".github/workflows/code-quality.yml" ||
    (!path.includes("/") && !path.endsWith(".md"))
  );
}

/**
 * Whether a run verifies the ADE: always for a dispatched or scheduled run and for changes that
 * cannot be read; otherwise when a changed file decides the ADE jobs' result.
 */
export function adeVerificationRequired({ eventName, paths }) {
  if (!["push", "pull_request"].includes(eventName) || paths === null) return true;
  return paths.some(decidesAdeResult);
}
