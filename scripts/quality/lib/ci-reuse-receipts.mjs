import { execFileSync } from "node:child_process";

import { ADE_JOB_NAMES } from "./ci-ade-scope.mjs";
import { LANDED_COVERAGE } from "./ci-change-classification.mjs";
import { holdsEveryCiTestShard } from "./ci-test-shard-jobs.mjs";

/** The workflow whose runs verify a commit. */
export const CODE_QUALITY_PATH = ".github/workflows/code-quality.yml";

const succeededJob = (name) => (succeeded) => succeeded.has(name);

/**
 * Each reusable component, the artifact name prefix, and whether a run's succeeded job names
 * executed it. The tests receipt needs every shard of the run's own matrix, whatever its count.
 */
export const CI_REUSE_COMPONENTS = Object.freeze({
  build: { prefix: "lervo-ci-build-", executed: succeededJob("Release manifest and SBOM") },
  // A build that generated the release metadata instead of matching the committed files.
  generatedBuild: {
    prefix: "lervo-ci-build-generated-",
    executed: succeededJob("Release manifest and SBOM"),
  },
  tests: { prefix: "lervo-ci-tests-", executed: holdsEveryCiTestShard },
  distribution: {
    prefix: "lervo-ci-distribution-",
    executed: succeededJob("Distribution smoke checks"),
  },
  ade: {
    prefix: "lervo-ci-ade-",
    executed: (succeeded) => ADE_JOB_NAMES.every((name) => succeeded.has(name)),
  },
});

export const ciReuseArtifactName = (component, digest) =>
  `${CI_REUSE_COMPONENTS[component].prefix}${digest}`;

function githubApi(path) {
  return JSON.parse(
    execFileSync("gh", ["api", path], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 }),
  );
}

/**
 * One plan's reader. Each path is read once, since the tests, build and distribution receipts of
 * one tree usually name the same run, `refused` lists the paths whose read failed, and
 * `outcome()` gives the plan's `reuseLookup`. A refused
 * read means the plan could not look, not that no run verified the content (ADR-0704): on
 * 2026-12-04 an exhausted Actions token made main run the full suite again on a tree its pull
 * request had verified.
 */
export function createReuseLookup(request = githubApi) {
  const answers = new Map();
  const refused = [];
  let sent = 0;
  const read = (path) => {
    if (!answers.has(path)) {
      sent += 1;
      try {
        answers.set(path, request(path));
      } catch (error) {
        refused.push(path);
        throw error;
      }
    }
    return answers.get(path);
  };
  // `skipped` when the plan sent no request (the daily audit, a scope below full): a null in
  // `reusedRuns` then says nothing about earlier runs. `read` means every request was answered.
  const outcome = () => (refused.length > 0 ? "refused" : sent > 0 ? "read" : "skipped");
  return { read, refused, outcome };
}

/** Whether `run` is a Code quality run of this repository, not of a fork, that ended with a pass. */
export const isVerifiedOwnRun = (run, repository) =>
  run.path === CODE_QUALITY_PATH &&
  run.status === "completed" &&
  run.conclusion === "success" &&
  run.repository?.full_name === repository &&
  run.head_repository?.full_name === repository;

/**
 * Finds a completed, successful Code quality run in this repository whose own jobs executed the
 * component for the same content digest. A receipt artifact only points at that run: the run's
 * conclusion and the exact job results are what establish the earlier verification. Forks,
 * other workflows, unfinished runs and failed jobs never qualify. Any API failure means no reuse.
 */
export function findReusableRun({ repository, component, digest, request = githubApi }) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(repository)) return null;
  if (!/^[a-f0-9]{40,64}$/u.test(digest)) return null;
  const definition = CI_REUSE_COMPONENTS[component];
  if (!definition) return null;
  try {
    const name = ciReuseArtifactName(component, digest);
    const { artifacts = [] } = request(
      `repos/${repository}/actions/artifacts?name=${name}&per_page=20`,
    );
    for (const artifact of artifacts) {
      if (artifact.name !== name || artifact.expired) continue;
      const runId = artifact.workflow_run?.id;
      if (!Number.isSafeInteger(runId)) continue;
      const run = request(`repos/${repository}/actions/runs/${runId}`);
      if (!isVerifiedOwnRun(run, repository)) continue;
      const { jobs = [] } = request(
        `repos/${repository}/actions/runs/${runId}/jobs?filter=latest&per_page=100`,
      );
      const succeeded = new Set(
        jobs.filter((job) => job.conclusion === "success").map((job) => job.name),
      );
      if (definition.executed(succeeded)) return runId;
    }
  } catch {
    return null;
  }
  return null;
}

/** The build receipt component for a run's release metadata mode (ADR-0572). */
export const ciBuildComponent = (releaseMetadata) =>
  releaseMetadata === "generated" ? "generatedBuild" : "build";

/** The event of the daily audit, which reuses nothing (ADR-0564). */
const DAILY_AUDIT_EVENT = "schedule";

/**
 * Decides what this run may reuse. Tests reuse by the release-metadata-normalized digest. The build
 * and quality checks reuse only for the exact tree, together with tests, and only when any required
 * distribution check can be reused too, because distribution consumes this run's build. A run that
 * must match the committed release metadata reuses only a build that matched it; any other mode
 * counts as that one. The daily audit exists to catch results that change with time on unchanged
 * content, so it reuses nothing.
 */
function planBuildAndTests({
  coverage,
  distributionRequired,
  digests,
  find,
  eventName,
  releaseMetadata,
}) {
  const none = { quality: false, build: null, tests: null, distribution: null };
  // The landing ran the quality checks on this tree (ADR-1187).
  if (coverage === LANDED_COVERAGE) return { ...none, quality: true };
  if (coverage !== "full" || eventName === DAILY_AUDIT_EVENT) return none;
  const tests = find("tests", digests.tests);
  if (tests === null) return none;
  const build = find(ciBuildComponent(releaseMetadata), digests.tree);
  const distribution = distributionRequired ? find("distribution", digests.tree) : null;
  if (build === null || (distributionRequired && distribution === null)) return { ...none, tests };
  return { quality: true, build, tests, distribution };
}

/**
 * The ADE jobs read a small part of the repository, so they reuse by their own digest, whatever the
 * other components do. A run the plan asks for no ADE verdict looks nothing up.
 */
function planAde({ adeRequired, digests, find, eventName }) {
  return adeRequired && eventName !== DAILY_AUDIT_EVENT ? find("ade", digests.ade) : null;
}

/** What this run may take from an earlier one, component by component; null means it runs it. */
export const planCiReuse = (input) => ({ ...planBuildAndTests(input), ade: planAde(input) });
