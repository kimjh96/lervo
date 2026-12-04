import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { KnowledgePublicationForgeError } from "../src/knowledge-publication-forge.js";
import { InvalidResponse } from "../src/knowledge-publication-github-cli.js";
import { createGitHubKnowledgePublicationForge } from "../src/knowledge-publication-github.js";
import {
  readKnowledgePublicationReleaseHold,
  readReleaseMergeHold,
  RELEASE_CANDIDATE_BRANCH,
  RELEASE_PREPARATION_AUTHOR,
  RELEASE_PREPARATION_SUBJECT,
  RELEASE_PULL_REQUEST_LABEL,
  RELEASE_WORKFLOWS,
} from "../src/knowledge-publication-release-hold.js";
import type { KnowledgePublicationSettings } from "../src/knowledge-publication-settings.js";
import {
  commit,
  developer,
  directories,
  execute,
  git,
  knowledge,
  setup,
} from "./knowledge-publication-fixture.js";

const settings = {
  remote: "origin",
  baseBranch: "main",
  branch: "lervo/knowledge-outputs",
} as KnowledgePublicationSettings;

/** The release workflows on the base; signals 2 and 3 are read only where one exists. */
const tooling = { [RELEASE_WORKFLOWS[1]]: "name: CLI release in pull request\n" };

const release = {
  GIT_AUTHOR_NAME: RELEASE_PREPARATION_AUTHOR,
  GIT_AUTHOR_EMAIL: "lervo-release[bot]@users.noreply.github.com",
  GIT_COMMITTER_NAME: RELEASE_PREPARATION_AUTHOR,
  GIT_COMMITTER_EMAIL: "lervo-release[bot]@users.noreply.github.com",
};

async function clone(remote: string) {
  const other = await mkdtemp(resolve(tmpdir(), "lervo-release-hold-"));
  directories.push(other);
  const path = resolve(other, "clone");
  await execute("git", ["clone", "--quiet", remote, path]);
  return path;
}

/** Merges a prepared candidate into the remote base, as the release pull request does. */
async function landPreparation(remote: string, subject = RELEASE_PREPARATION_SUBJECT) {
  const path = await clone(remote);
  await git(path, ["checkout", "--quiet", "-b", RELEASE_CANDIDATE_BRANCH]);
  await commit(path, "apps/cli/package.json", `{"version":"${Date.now()}"}\n`, release, subject);
  await git(path, ["checkout", "--quiet", "main"]);
  await git(path, ["merge", "--quiet", "--no-ff", "--no-edit", RELEASE_CANDIDATE_BRANCH]);
  await git(path, ["push", "--quiet", "origin", "main"]);
  return path;
}

async function tagBase(path: string, tag: string) {
  await git(path, ["tag", "-a", tag, "-m", `Release @lervo/cli ${tag}`, "main"]);
  await git(path, ["push", "--quiet", "origin", tag]);
}

const fetchBase = (root: string) =>
  git(root, [
    "fetch",
    "--quiet",
    "--no-tags",
    "origin",
    "+refs/heads/main:refs/remotes/origin/main",
  ]);

describe("knowledge publication release hold (ADR-0686)", () => {
  it("is clear in a repository without the release tooling, and asks GitHub nothing", async () => {
    const { root } = await setup();
    // The working tree has a workflow the fetched base lacks; only the base counts.
    await mkdir(resolve(root, ".github/workflows"), { recursive: true });
    await writeFile(resolve(root, RELEASE_WORKFLOWS[0]), "name: local only\n");
    const untouched = {
      findPullRequest: vi.fn(async () => null),
      labeledPullRequests: vi.fn(async () => []),
    };
    await expect(
      readKnowledgePublicationReleaseHold({ root, settings, forge: untouched }),
    ).resolves.toBe("clear");
    expect(untouched.findPullRequest).toHaveBeenCalledTimes(0);
    expect(untouched.labeledPullRequests).toHaveBeenCalledTimes(0);
  });

  it("is clear where the release tooling exists and nothing is in flight", async () => {
    const { root, forge } = await setup({ seed: tooling });
    await expect(readKnowledgePublicationReleaseHold({ root, settings, forge })).resolves.toBe(
      "clear",
    );
  });

  it("holds while the base carries a preparation no release tag contains, even without the release workflows", async () => {
    const { root, remote, forge } = await setup();
    const other = await landPreparation(remote);
    await fetchBase(root);
    await expect(readKnowledgePublicationReleaseHold({ root, settings, forge })).resolves.toBe(
      "release_in_flight",
    );
    // An older release tag does not contain the new preparation.
    await git(other, ["tag", "-a", "v0.1.0", "-m", "old", "main~1"]);
    await git(other, ["push", "--quiet", "origin", "v0.1.0"]);
    await expect(readKnowledgePublicationReleaseHold({ root, settings, forge })).resolves.toBe(
      "release_in_flight",
    );
    await tagBase(other, "v0.2.0");
    await expect(readKnowledgePublicationReleaseHold({ root, settings, forge })).resolves.toBe(
      "clear",
    );
    // Later work on the base after the tag does not hold.
    await commit(other, "src/later.ts", "export {};\n", developer, "feat: later work");
    await git(other, ["push", "--quiet", "origin", "main"]);
    await fetchBase(root);
    await expect(readKnowledgePublicationReleaseHold({ root, settings, forge })).resolves.toBe(
      "clear",
    );
  });

  it("ignores a commit whose author or subject only resembles a preparation", async () => {
    const { root, remote, forge } = await setup();
    await landPreparation(remote, `${RELEASE_PREPARATION_SUBJECT} notes`);
    const other = await clone(remote);
    await commit(other, "apps/cli/package.json", "{}\n", developer, RELEASE_PREPARATION_SUBJECT);
    await git(other, ["push", "--quiet", "origin", "main"]);
    await fetchBase(root);
    await expect(readKnowledgePublicationReleaseHold({ root, settings, forge })).resolves.toBe(
      "clear",
    );
  });

  it("holds while a release candidate or a labeled release pull request is open", async () => {
    const { root, forge } = await setup({ seed: tooling });
    forge.pullRequests.push({
      number: 41,
      url: "https://github.invalid/pull/41",
      state: "open",
      headSha: "c".repeat(40),
      title: "feat: work",
      body: "",
      mergeCommit: null,
      head: "feature",
      base: "main",
    });
    forge.labels.set(41, [RELEASE_PULL_REQUEST_LABEL]);
    await expect(readKnowledgePublicationReleaseHold({ root, settings, forge })).resolves.toBe(
      "release_in_flight",
    );
    forge.labels.delete(41);
    await expect(readKnowledgePublicationReleaseHold({ root, settings, forge })).resolves.toBe(
      "clear",
    );
    const candidate = {
      findPullRequest: async ({ head }: { head: string }) =>
        head === RELEASE_CANDIDATE_BRANCH ? forge.pullRequests[0]! : null,
      labeledPullRequests: async () => [],
    };
    await expect(
      readKnowledgePublicationReleaseHold({ root, settings, forge: candidate }),
    ).resolves.toBe("release_in_flight");
  });

  it("holds on a Git failure, an invalid response, or an unclassified forge failure", async () => {
    const { root, remote, forge } = await setup({ seed: tooling });
    for (const error of [
      new KnowledgePublicationForgeError("find", 1, "unknown"),
      new KnowledgePublicationForgeError("find", null, "invalid_response"),
      new InvalidResponse("The GitHub labeled pull request list is invalid."),
    ]) {
      forge.labeledError = error;
      await expect(readKnowledgePublicationReleaseHold({ root, settings, forge })).resolves.toBe(
        "release_unreadable",
      );
    }
    forge.labeledError = null;
    // The tags cannot be listed once a preparation needs them.
    await landPreparation(remote);
    await fetchBase(root);
    await expect(
      readKnowledgePublicationReleaseHold({
        root,
        settings: { ...settings, remote: "missing" },
        forge,
      }),
    ).resolves.toBe("release_unreadable");
  });

  it.each([
    ["rate-limited", "rate_limited", "gh find exit 1 rate_limited", true],
    ["credential-refused", "auth", "gh find exit 4 auth", false],
  ] as const)(
    "keeps a %s release read as a publication failure",
    async (_label, failureClass, detail, transient) => {
      const { root, forge, publish } = await setup({ seed: tooling });
      forge.labeledError = new KnowledgePublicationForgeError(
        "find",
        failureClass === "auth" ? 4 : 1,
        failureClass,
      );
      await expect(
        readKnowledgePublicationReleaseHold({ root, settings, forge }),
      ).rejects.toMatchObject({ failureClass });
      forge.checkState = "passed";
      await commit(root, "docs/runtime.md", `# Runtime\n\n${failureClass}.\n`, knowledge);
      const outcome = await publish();
      expect(outcome).toMatchObject({
        state: { failure: { code: "knowledge_publication_merge_failed", detail } },
      });
      expect(outcome).not.toHaveProperty("state.wait");
      // A transient class keeps the existing backoff; auth waits for a person's credential.
      expect(outcome.status).toBe("published");
      if (outcome.status === "published") expect(outcome.retryAfterMs !== null).toBe(transient);
      expect(forge.merges).toBe(0);
    },
  );

  it("lets an unexpected error fail the publication instead of holding it", async () => {
    const { root, forge, publish } = await setup({ seed: tooling });
    forge.labeledError = new TypeError("a defect");
    await expect(readKnowledgePublicationReleaseHold({ root, settings, forge })).rejects.toThrow(
      TypeError,
    );
    forge.checkState = "passed";
    await commit(root, "docs/runtime.md", "# Runtime\n\nDefect.\n", knowledge);
    const outcome = await publish();
    expect(outcome).toMatchObject({
      state: { failure: { code: "knowledge_publication_merge_failed" } },
    });
    expect(outcome).not.toHaveProperty("state.wait");
    expect(forge.merges).toBe(0);
  });

  it(
    "keeps the publication open while a release is in flight and merges after its tag",
    { timeout: 60_000 },
    async () => {
      const { root, remote, forge, publish } = await setup();
      forge.checkState = "passed";
      const other = await landPreparation(remote);
      await commit(root, "docs/runtime.md", "# Runtime\n\nHeld.\n", knowledge);
      await expect(publish()).resolves.toMatchObject({
        state: {
          status: "awaiting_checks",
          wait: { kind: "gate", reason: "release_in_flight", attempts: 1 },
        },
      });
      expect(forge.merges).toBe(0);
      expect(forge.pullRequests.filter((pr) => pr.state === "open")).toHaveLength(1);
      await git(other, ["fetch", "--quiet", "origin"]);
      await git(other, ["reset", "--quiet", "--hard", "origin/main"]);
      await tagBase(other, "v1.0.0");
      await expect(publish()).resolves.toMatchObject({ state: { status: "merged" } });
      expect(forge.merges).toBe(1);
    },
  );

  it("lists labeled pull requests from this repository only, and refuses a partial list", async () => {
    const calls: string[][] = [];
    let answer: unknown[] = [
      { number: 5, isCrossRepository: true },
      { number: 6, isCrossRepository: false },
    ];
    const forge = createGitHubKnowledgePublicationForge({
      repositoryRoot: "/repository",
      repository: "kimjh96/lervo",
      run: async (args) => {
        calls.push(args);
        return JSON.stringify(answer);
      },
    });
    await expect(forge.labeledPullRequests({ base: "main", label: "release" })).resolves.toEqual([
      6,
    ]);
    expect(calls[0]).toEqual([
      "pr",
      "list",
      "--base",
      "main",
      "--label",
      "release",
      "--state",
      "open",
      "--limit",
      "51",
      "--json",
      "number,isCrossRepository",
      "--repo",
      "kimjh96/lervo",
    ]);
    answer = Array.from({ length: 51 }, (_, index) => ({
      number: index + 1,
      isCrossRepository: false,
    }));
    await expect(
      forge.labeledPullRequests({ base: "main", label: "release" }),
    ).rejects.toMatchObject({ failureClass: "invalid_response" });
  });

  it("uses the markers the release tooling writes", async () => {
    const repository = resolve(import.meta.dirname, "../../..");
    const read = (path: string) => readFile(resolve(repository, path), "utf8");
    const commitScript = await read("scripts/release/lib/release-preparation-commit.sh");
    expect(commitScript).toContain(`release_prepare_subject='${RELEASE_PREPARATION_SUBJECT}'`);
    const candidate = await read("scripts/release/lib/reconcile-release-candidate.sh");
    expect(candidate).toContain(`--head ${RELEASE_CANDIDATE_BRANCH}`);
    expect(candidate).toContain(`--title '${RELEASE_PREPARATION_SUBJECT}'`);
    const workflow = await read(".github/workflows/release-pull-request.yml");
    expect(workflow).toContain(`github.event.label.name == '${RELEASE_PULL_REQUEST_LABEL}'`);
    expect(workflow).toContain(`= '${RELEASE_PREPARATION_AUTHOR}'`);
    expect(workflow).toContain(`= '${RELEASE_PREPARATION_SUBJECT}'`);
    for (const path of RELEASE_WORKFLOWS) await expect(read(path)).resolves.not.toBe("");
    const tag = await read("scripts/release/lib/release-tag.mjs");
    expect(tag).toContain("const tag = `v${version}`;");
  });
});

describe("release merge hold for an agent's merge (ADR-0712)", () => {
  const target = { remote: "origin", baseBranch: "main" };

  it("names both kinds of open release pull request", async () => {
    const { root } = await setup({ seed: tooling });
    const forge = {
      findPullRequest: vi.fn(async ({ head }: { head: string }) =>
        head === RELEASE_CANDIDATE_BRANCH ? { number: 41 } : null,
      ),
      labeledPullRequests: vi.fn(async () => [52]),
    } as unknown as Parameters<typeof readReleaseMergeHold>[0]["forge"];
    await expect(readReleaseMergeHold({ root, target, forge })).resolves.toEqual({
      hold: "release_in_flight",
      releasePullRequests: [41, 52],
    });
  });

  it("is clear without release pull requests, and holds every merge for an untagged preparation", async () => {
    const { root, remote } = await setup({ seed: tooling });
    const forge = {
      findPullRequest: vi.fn(async () => null),
      labeledPullRequests: vi.fn(async () => []),
    };
    await expect(readReleaseMergeHold({ root, target, forge })).resolves.toEqual({
      hold: "clear",
      releasePullRequests: [],
    });
    await landPreparation(remote);
    await fetchBase(root);
    forge.findPullRequest.mockClear();
    await expect(readReleaseMergeHold({ root, target, forge })).resolves.toEqual({
      hold: "release_in_flight",
      releasePullRequests: [],
    });
    expect(forge.findPullRequest).toHaveBeenCalledTimes(0);
  });

  it("holds no merge in a repository without the release workflows, and asks nothing", async () => {
    const { root, remote } = await setup();
    await landPreparation(remote);
    await fetchBase(root);
    const forge = {
      findPullRequest: vi.fn(async () => null),
      labeledPullRequests: vi.fn(async () => []),
    };
    await expect(readReleaseMergeHold({ root, target, forge })).resolves.toEqual({
      hold: "clear",
      releasePullRequests: [],
    });
    expect(forge.findPullRequest).toHaveBeenCalledTimes(0);
  });

  it("reads an unclassified forge failure as unreadable and lets a classified one throw", async () => {
    const { root } = await setup({ seed: tooling });
    const failing = (error: Error) => ({
      findPullRequest: async () => {
        throw error;
      },
      labeledPullRequests: async () => [],
    });
    await expect(
      readReleaseMergeHold({
        root,
        target,
        forge: failing(new KnowledgePublicationForgeError("find", 1, "unknown")),
      }),
    ).resolves.toEqual({ hold: "release_unreadable", releasePullRequests: [] });
    await expect(
      readReleaseMergeHold({
        root,
        target,
        forge: failing(new KnowledgePublicationForgeError("find", 4, "auth")),
      }),
    ).rejects.toThrow(KnowledgePublicationForgeError);
  });
});
