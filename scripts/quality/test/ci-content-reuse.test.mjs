import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { ADE_JOB_NAMES } from "../lib/ci-ade-scope.mjs";
import { computeCiContentDigests } from "../lib/ci-content-digest.mjs";
import {
  ciBuildComponent,
  ciReuseArtifactName,
  createReuseLookup,
  findReusableRun,
  planCiReuse,
} from "../lib/ci-reuse-receipts.mjs";
import { CI_TEST_SHARD_COUNT, ciTestShardJobName } from "../lib/ci-test-shard-jobs.mjs";

const roots = [];
afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

async function repository() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-ci-reuse-"));
  roots.push(root);
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "--quiet");
  git("config", "user.name", "CI Fixture");
  git("config", "user.email", "ci@example.invalid");
  await mkdir(resolve(root, "apps/cli/src"), { recursive: true });
  await mkdir(resolve(root, ".changes"), { recursive: true });
  const write = (path, content) => writeFile(resolve(root, path), content);
  const commit = async (files) => {
    for (const [path, content] of Object.entries(files)) await write(path, content);
    git("add", "-A");
    git("commit", "--quiet", "-m", "fixture");
    return git("rev-parse", "HEAD");
  };
  return { root, commit };
}

const manifest = (version, extra = {}) =>
  `${JSON.stringify({ name: "@lervo/cli", version, ...extra }, null, 2)}\n`;

describe("CI content digests", () => {
  it("keeps the test digest across release preparation and changes it for source", async () => {
    const { root, commit } = await repository();
    const source = await commit({
      "apps/cli/src/main.ts": "export {};\n",
      "apps/cli/package.json": manifest("0.1.0"),
      "apps/cli/release-artifact-manifest.json": '{"version":"0.1.0"}\n',
      "apps/cli/release-sbom.cdx.json": '{"version":"0.1.0"}\n',
      ".changes/relint_a.yaml": "impact: patch\n",
    });
    const candidate = await commit({
      "apps/cli/package.json": manifest("0.1.1"),
      "apps/cli/release-artifact-manifest.json": '{"version":"0.1.1"}\n',
      "apps/cli/release-sbom.cdx.json": '{"version":"0.1.1"}\n',
      ".changes/current-release.md": "## What's changed\n",
    });
    const before = computeCiContentDigests({ repositoryRoot: root, revision: source });
    const after = computeCiContentDigests({ repositoryRoot: root, revision: candidate });
    expect(after.tree).not.toBe(before.tree);
    expect(after.tests).toBe(before.tests);

    const dependency = await commit({
      "apps/cli/package.json": manifest("0.1.1", { dependencies: { zod: "4.4.3" } }),
    });
    expect(computeCiContentDigests({ repositoryRoot: root, revision: dependency }).tests).not.toBe(
      after.tests,
    );
    const code = await commit({ "apps/cli/src/main.ts": "export const changed = true;\n" });
    expect(computeCiContentDigests({ repositoryRoot: root, revision: code }).tests).not.toBe(
      after.tests,
    );
  });
});

describe("the ADE digest", () => {
  it("changes only with a file that decides whether the ADE is verified", async () => {
    const { root, commit } = await repository();
    await mkdir(resolve(root, "apps/ade/src"), { recursive: true });
    const adeAt = async (files) =>
      computeCiContentDigests({ repositoryRoot: root, revision: await commit(files) }).ade;
    const first = await adeAt({
      "apps/ade/src/App.tsx": "export {};\n",
      "apps/cli/src/main.ts": "export {};\n",
      "package.json": "{}\n",
    });
    expect(await adeAt({ "apps/cli/src/main.ts": "export const other = true;\n" })).toBe(first);
    expect(await adeAt({ "README.md": "# Lervo\n" })).toBe(first);
    const withRootFile = await adeAt({ "package.json": '{"private":true}\n' });
    expect(withRootFile).not.toBe(first);
    expect(await adeAt({ "apps/ade/src/App.tsx": "export const changed = true;\n" })).not.toBe(
      withRootFile,
    );
  });
});

const repositoryName = "owner/lervo";
const digest = "a".repeat(40);
const successfulRun = {
  id: 7,
  path: ".github/workflows/code-quality.yml",
  status: "completed",
  conclusion: "success",
  repository: { full_name: repositoryName },
  head_repository: { full_name: repositoryName },
};
const shardJobsOf = (count) =>
  Array.from({ length: count }, (_, index) => ({
    name: ciTestShardJobName(index + 1, count),
    conclusion: "success",
  }));
const testJobs = shardJobsOf(CI_TEST_SHARD_COUNT);

function api({ artifacts, run = successfulRun, jobs = testJobs }) {
  return (path) => {
    if (path.includes("/actions/artifacts?")) return { artifacts };
    if (path.endsWith("/jobs?filter=latest&per_page=100")) return { jobs };
    if (path.includes("/actions/runs/")) return run;
    throw new Error(`unexpected ${path}`);
  };
}
const artifact = (overrides = {}) => ({
  name: `lervo-ci-tests-${digest}`,
  expired: false,
  workflow_run: { id: 7 },
  ...overrides,
});
const find = (request) =>
  findReusableRun({ repository: repositoryName, component: "tests", digest, request });

describe("CI reuse receipts", () => {
  it("reuses only a completed successful same-repository run whose own jobs passed", () => {
    expect(find(api({ artifacts: [artifact()] }))).toBe(7);
    // A run is judged by its own matrix, so one from before a shard count change still counts.
    expect(find(api({ artifacts: [artifact()], jobs: shardJobsOf(4) }))).toBe(7);
    for (const rejected of [
      api({ artifacts: [artifact({ expired: true })] }),
      api({ artifacts: [artifact({ name: `lervo-ci-tests-${"b".repeat(40)}` })] }),
      api({ artifacts: [artifact()], run: { ...successfulRun, conclusion: "failure" } }),
      api({ artifacts: [artifact()], run: { ...successfulRun, status: "in_progress" } }),
      api({
        artifacts: [artifact()],
        run: { ...successfulRun, path: ".github/workflows/other.yml" },
      }),
      api({
        artifacts: [artifact()],
        run: { ...successfulRun, head_repository: { full_name: "fork/lervo" } },
      }),
      api({ artifacts: [artifact()], jobs: testJobs.slice(1) }),
      api({
        artifacts: [artifact()],
        jobs: [...testJobs.slice(1), { name: ciTestShardJobName(1), conclusion: "skipped" }],
      }),
      api({ artifacts: [artifact()], jobs: testJobs.slice(0, -1) }),
      api({ artifacts: [artifact()], jobs: [...shardJobsOf(4), ...testJobs.slice(4)] }),
      () => {
        throw new Error("api unavailable");
      },
    ])
      expect(find(rejected)).toBeNull();
    expect(
      findReusableRun({
        repository: repositoryName,
        component: "tests",
        digest: "../x",
        request: api({ artifacts: [artifact()] }),
      }),
    ).toBeNull();
  });

  it("reads a run once for every component and reports a refused lookup", () => {
    const paths = [];
    const answer = api({ artifacts: [artifact()] });
    const lookup = createReuseLookup((path) => {
      paths.push(path);
      return answer(path);
    });
    expect(find(lookup.read)).toBe(7);
    expect(find(lookup.read)).toBe(7);
    // The second lookup read nothing new: the receipt list, the run and its jobs were each read once.
    expect(paths).toHaveLength(3);
    expect(lookup.refused).toEqual([]);
    expect(lookup.outcome()).toBe("read");

    const limited = createReuseLookup(() => {
      throw new Error("gh: API rate limit exceeded for installation (HTTP 403)");
    });
    expect(find(limited.read)).toBeNull();
    expect(limited.refused).toEqual([
      `repos/${repositoryName}/actions/artifacts?name=lervo-ci-tests-${digest}&per_page=20`,
    ]);
    expect(limited.outcome()).toBe("refused");

    // The daily audit and a scope below full plan no reuse and send no request.
    for (const plan of [
      { coverage: "full", eventName: "schedule" },
      { coverage: "documentation_only", eventName: "push" },
    ]) {
      const idle = createReuseLookup(() => {
        throw new Error("no request expected");
      });
      planCiReuse({
        ...plan,
        distributionRequired: false,
        digests: { tree: "t".repeat(40), tests: "s".repeat(40), ade: "e".repeat(40) },
        find: (component, value) =>
          findReusableRun({
            repository: repositoryName,
            component,
            digest: value,
            request: idle.read,
          }),
      });
      expect(idle.outcome()).toBe("skipped");
    }
  });

  it("reuses build and quality only with tests and any required distribution", () => {
    const digests = { tree: "t".repeat(40), tests: "s".repeat(40), ade: "e".repeat(40) };
    const available = (components) => (component) => (components.includes(component) ? 9 : null);
    expect(
      planCiReuse({
        coverage: "documentation_only",
        distributionRequired: false,
        digests,
        find: available(["build", "tests"]),
      }),
    ).toEqual({ quality: false, build: null, tests: null, distribution: null, ade: null });
    expect(
      planCiReuse({
        coverage: "full",
        distributionRequired: false,
        digests,
        find: available(["build"]),
      }),
    ).toEqual({ quality: false, build: null, tests: null, distribution: null, ade: null });
    expect(
      planCiReuse({
        coverage: "full",
        distributionRequired: false,
        digests,
        find: available(["tests"]),
      }),
    ).toEqual({ quality: false, build: null, tests: 9, distribution: null, ade: null });
    expect(
      planCiReuse({
        coverage: "full",
        distributionRequired: true,
        digests,
        find: available(["build", "tests"]),
      }),
    ).toEqual({ quality: false, build: null, tests: 9, distribution: null, ade: null });
    expect(
      planCiReuse({
        coverage: "full",
        distributionRequired: true,
        digests,
        find: available(["build", "tests", "distribution"]),
      }),
    ).toEqual({ quality: true, build: 9, tests: 9, distribution: 9, ade: null });
  });

  it("reuses a build only when it verified the release metadata the same way", () => {
    const digests = { tree: "t".repeat(40), tests: "s".repeat(40), ade: "e".repeat(40) };
    const plan = (releaseMetadata, components) =>
      planCiReuse({
        coverage: "full",
        distributionRequired: true,
        digests,
        find: (component) => (components.includes(component) ? 9 : null),
        eventName: "pull_request",
        releaseMetadata,
      });
    const all = { quality: true, build: 9, tests: 9, distribution: 9, ade: null };
    const testsOnly = { quality: false, build: null, tests: 9, distribution: null, ade: null };
    // An exact run never trusts a build that only generated the metadata.
    for (const releaseMetadata of ["exact", undefined, "unknown"]) {
      expect(plan(releaseMetadata, ["build", "tests", "distribution"])).toEqual(all);
      expect(plan(releaseMetadata, ["generatedBuild", "tests", "distribution"])).toEqual(testsOnly);
    }
    expect(plan("generated", ["generatedBuild", "tests", "distribution"])).toEqual(all);
    expect(plan("generated", ["build", "tests", "distribution"])).toEqual(testsOnly);
    expect(ciReuseArtifactName(ciBuildComponent("generated"), digests.tree)).toBe(
      `lervo-ci-build-generated-${digests.tree}`,
    );
    expect(ciReuseArtifactName(ciBuildComponent("exact"), digests.tree)).toBe(
      `lervo-ci-build-${digests.tree}`,
    );
  });

  it("never reuses on the daily audit, which exists to catch time-dependent results", () => {
    const digests = { tree: "t".repeat(40), tests: "s".repeat(40), ade: "e".repeat(40) };
    const everything = () => 9;
    const none = { quality: false, build: null, tests: null, distribution: null, ade: null };
    expect(
      planCiReuse({
        coverage: "full",
        distributionRequired: true,
        digests,
        find: everything,
        eventName: "schedule",
      }),
    ).toEqual(none);
    for (const eventName of ["push", "pull_request", "workflow_dispatch"])
      expect(
        planCiReuse({
          coverage: "full",
          distributionRequired: true,
          digests,
          find: everything,
          eventName,
        }),
      ).toEqual({ quality: true, build: 9, tests: 9, distribution: 9, ade: null });
  });

  it("reuses the ADE verdict by its own digest, whatever else is reused", () => {
    const digests = { tree: "t".repeat(40), tests: "s".repeat(40), ade: "e".repeat(40) };
    const asked = [];
    const plan = (overrides) =>
      planCiReuse({
        coverage: "full",
        distributionRequired: false,
        adeRequired: true,
        digests,
        find: (component, value) => {
          asked.push([component, value]);
          return component === "ade" ? 9 : null;
        },
        eventName: "push",
        ...overrides,
      }).ade;
    expect(plan({})).toBe(9);
    // An ADE specification changes documents alone, and the ADE is still verified.
    expect(plan({ coverage: "documentation_only" })).toBe(9);
    expect(asked).toContainEqual(["ade", digests.ade]);
    asked.length = 0;
    expect(plan({ adeRequired: false })).toBeNull();
    expect(plan({ eventName: "schedule" })).toBeNull();
    expect(asked.filter(([component]) => component === "ade")).toEqual([]);
  });

  it("takes an ADE verdict only from a run that passed every ADE job", () => {
    const named = [artifact({ name: `lervo-ci-ade-${digest}` })];
    const jobs = ADE_JOB_NAMES.map((name) => ({ name, conclusion: "success" }));
    const ade = (request) =>
      findReusableRun({ repository: repositoryName, component: "ade", digest, request });
    expect(ade(api({ artifacts: named, jobs }))).toBe(7);
    for (const missing of ADE_JOB_NAMES)
      expect(
        ade(api({ artifacts: named, jobs: jobs.filter(({ name }) => name !== missing) })),
      ).toBeNull();
  });
});
