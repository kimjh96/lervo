import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createAnchorChecker, type PlanItem } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { createAnchorProbes } from "../src/anchor-probes.js";

const REPO = "kimjh96/lervo";
let roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots = [];
});

async function repository(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "lervo-anchor-probes-"));
  roots.push(root);
  return root;
}

function failure(stderr: string, code?: string): Error {
  return Object.assign(new Error("gh failed"), { stderr, ...(code === undefined ? {} : { code }) });
}

const pull = (state: string, head: string, merged = false) =>
  JSON.stringify({
    state,
    merged,
    head: { sha: head },
    merge_commit_sha: merged ? "BF06749BD" : null,
  });

function gh(answers: Record<string, string | Error>) {
  const asked: string[] = [];
  return {
    asked,
    run: async (args: string[]) => {
      const path = args[1] ?? "";
      asked.push(path);
      const answer =
        answers[path] ?? (path === `repos/${REPO}` ? REPO : failure("gh: Not Found (HTTP 404)"));
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}

const noPlan = () => ({ items: new Map<string, PlanItem>() });

describe("the probes the anchor check reads live state through", () => {
  it("reads a pull request, and whether the commit a message named is still on its branch", async () => {
    const forge = gh({
      [`repos/${REPO}/pulls/865`]: pull("open", "CA2F5721C00"),
      [`repos/${REPO}/compare/e8fb9354a...ca2f5721c00`]: "diverged\n",
      [`repos/${REPO}/compare/d91cd4b92...ca2f5721c00`]: "ahead\n",
      [`repos/${REPO}/pulls/866`]: pull("closed", "2b077161b", true),
    });
    const probes = createAnchorProbes({
      repositoryRoot: await repository(),
      readPlanLedger: noPlan,
      gh: forge.run,
    });
    // This forge does not know the commit, so its checks are null.
    expect(await probes.pullRequest(REPO, 865, "e8fb9354a")).toEqual({
      state: "open",
      head: "ca2f5721c00",
      commitOnBranch: false,
      ci: null,
    });
    expect(await probes.pullRequest(REPO, 865, "d91cd4b92")).toMatchObject({
      commitOnBranch: true,
    });
    expect(await probes.pullRequest(REPO, 865, "ca2f5721c")).toMatchObject({
      commitOnBranch: true,
    });
    expect(await probes.pullRequest(REPO, 866)).toEqual({
      state: "merged",
      head: "2b077161b",
      mergeCommit: "bf06749bd",
      commitOnBranch: null,
    });
    // An issue number answers 404 from `pulls/N`: it names no pull request.
    expect(await probes.pullRequest(REPO, 734)).toBeNull();
  });

  it("reads the checks of an open pull request's head, or of the commit its anchor names", async () => {
    const rollup = (oid: string, state: string | null, totalCount = 3) =>
      JSON.stringify({
        data: {
          repository: {
            object: {
              oid,
              statusCheckRollup: state === null ? null : { state, contexts: { totalCount } },
            },
          },
        },
      });
    const probesAnswering = (answers: Record<string, string>) => {
      const forge = gh({ [`repos/${REPO}/pulls/865`]: pull("open", "ca2f5721c00"), ...answers });
      const probes = createAnchorProbes({
        repositoryRoot: "/",
        readPlanLedger: noPlan,
        gh: async (args) => {
          // The rollup request names its commit as the last field.
          if (args[1] === "graphql") forge.asked.push(`graphql:${args.at(-1)}`);
          return forge.run(args);
        },
      });
      return { probes, asked: forge.asked };
    };
    const finished = probesAnswering({ graphql: rollup("CA2F5721C00", "FAILURE") });
    expect((await finished.probes.pullRequest(REPO, 865))?.ci).toEqual({
      headSha: "ca2f5721c00",
      checkCount: 3,
      allCompleted: true,
      conclusion: "failure",
    });
    expect(finished.asked).toContain("graphql:commit=ca2f5721c00");
    const running = probesAnswering({ graphql: rollup("ca2f5721c00", "PENDING") });
    expect((await running.probes.pullRequest(REPO, 865))?.ci).toMatchObject({
      allCompleted: false,
      conclusion: null,
    });
    // Right after a push the forge has made no checks yet.
    const none = probesAnswering({ graphql: rollup("ca2f5721c00", null) });
    expect((await none.probes.pullRequest(REPO, 865))?.ci).toEqual({
      headSha: "ca2f5721c00",
      checkCount: 0,
      allCompleted: false,
      conclusion: null,
    });
    const named = probesAnswering({ graphql: rollup("ca2f5721c00", "SUCCESS") });
    expect((await named.probes.pullRequest(REPO, 865, "CA2F5721C"))?.ci?.conclusion).toBe(
      "success",
    );
    expect(named.asked).toContain("graphql:commit=ca2f5721c");
    // A merged or closed pull request is not asked for its checks.
    const merged = gh({ [`repos/${REPO}/pulls/866`]: pull("closed", "2b077161b", true) });
    const mergedProbes = createAnchorProbes({
      repositoryRoot: "/",
      readPlanLedger: noPlan,
      gh: merged.run,
    });
    expect((await mergedProbes.pullRequest(REPO, 866))?.ci).toBeUndefined();
    expect(merged.asked).not.toContain("graphql");
  });

  it("counts a commit's checks unfinished while one of its check suites is still queued", async () => {
    const answer = (suites: { totalCount: number; nodes: { status: string }[] }) =>
      JSON.stringify({
        data: {
          repository: {
            object: {
              oid: "ca2f5721c00",
              statusCheckRollup: { state: "SUCCESS", contexts: { totalCount: 1 } },
              checkSuites: suites,
            },
          },
        },
      });
    const ci = async (suites: { totalCount: number; nodes: { status: string }[] }) => {
      const forge = gh({
        [`repos/${REPO}/pulls/865`]: pull("open", "ca2f5721c00"),
        graphql: answer(suites),
      });
      return (
        await createAnchorProbes({
          repositoryRoot: "/",
          readPlanLedger: noPlan,
          gh: forge.run,
        }).pullRequest(REPO, 865)
      )?.ci;
    };
    // A fast check finished, and a workflow's suite is queued with no runs yet: not finished.
    expect(
      await ci({ totalCount: 2, nodes: [{ status: "COMPLETED" }, { status: "QUEUED" }] }),
    ).toMatchObject({ allCompleted: false, conclusion: null });
    expect(
      await ci({ totalCount: 2, nodes: [{ status: "COMPLETED" }, { status: "COMPLETED" }] }),
    ).toMatchObject({ allCompleted: true, conclusion: "success" });
    // More suites than were read are never judged finished.
    expect(await ci({ totalCount: 60, nodes: [{ status: "COMPLETED" }] })).toMatchObject({
      allCompleted: false,
    });
  });

  it("tells a forge Lervo cannot use from one that did not answer", async () => {
    const root = await repository();
    const probesWith = (error: Error) =>
      createAnchorProbes({
        repositoryRoot: root,
        readPlanLedger: noPlan,
        gh: () => Promise.reject(error),
      });
    await expect(probesWith(failure("", "ENOENT")).pullRequest(REPO, 1)).rejects.toMatchObject({
      reason: "forge_unavailable",
    });
    await expect(
      probesWith(failure("To get started with GitHub CLI, please run:  gh auth login")).pullRequest(
        REPO,
        1,
      ),
    ).rejects.toMatchObject({ reason: "forge_unavailable" });
    await expect(
      probesWith(failure("API rate limit exceeded (HTTP 403)")).pullRequest(REPO, 1),
    ).rejects.toMatchObject({ reason: "forge_unreachable" });
    await expect(
      probesWith(failure("error connecting to api.github.com")).pullRequest(REPO, 1),
    ).rejects.toMatchObject({ reason: "forge_unreachable" });
  });

  it("tells a repository the login cannot read from a pull request that does not exist", async () => {
    // GitHub answers 404 for both; only a repository that reads makes a 404 mean "nothing".
    const hidden = "someone/private";
    const forge = gh({});
    const probes = createAnchorProbes({
      repositoryRoot: await repository(),
      readPlanLedger: noPlan,
      gh: forge.run,
    });
    await expect(probes.pullRequest(hidden, 3)).rejects.toMatchObject({
      reason: "forge_unavailable",
    });
    expect(await probes.pullRequest(REPO, 734)).toBeNull();
    expect(await probes.pullRequest(REPO, 735)).toBeNull();
    // The readable repository was asked once.
    expect(forge.asked.filter((path) => path === `repos/${REPO}`)).toHaveLength(1);
  });

  it("reads a tag from the remote, peeling an annotated one", async () => {
    const asked: string[][] = [];
    // As `git ls-remote` answers: each pattern matches its own ref exactly, so the peeled commit
    // of an annotated tag prints only when `^{}` is asked for.
    const remote: Record<string, string> = {
      "refs/tags/v0.75.2": "f9125879b86924b673be858d7635fa55f6377333",
      "refs/tags/v0.75.2^{}": "CA705FF09AF8F1E528E7F15943BAC15E5EE10419",
      "refs/tags/v0.74.0": "7777777000000000000000000000000000000000",
    };
    const git = async (args: string[]) => {
      asked.push(args);
      return args
        .slice(3)
        .filter((pattern) => remote[pattern] !== undefined)
        .map((pattern) => `${remote[pattern] as string}\t${pattern}\n`)
        .join("");
    };
    const probes = createAnchorProbes({
      repositoryRoot: await repository(),
      readPlanLedger: noPlan,
      git,
    });
    expect(await probes.tag("v0.75.2")).toBe("ca705ff09af8f1e528e7f15943bac15e5ee10419");
    expect(asked[0]).toEqual([
      "ls-remote",
      "--tags",
      "origin",
      "refs/tags/v0.75.2",
      "refs/tags/v0.75.2^{}",
    ]);
    // A lightweight tag has no peeled line, and names its commit itself.
    expect(await probes.tag("v0.74.0")).toBe("7777777000000000000000000000000000000000");
    expect(await probes.tag("v9.9.9")).toBeNull();
  });

  it("hashes a file in the repository and refuses one outside it", async () => {
    const root = await repository();
    await writeFile(join(root, "a.md"), "hello\n");
    const probes = createAnchorProbes({ repositoryRoot: root, readPlanLedger: noPlan });
    expect(await probes.fileSha256("a.md")).toBe(
      "5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03",
    );
    expect(await probes.fileSha256("gone.md")).toBeNull();
    await expect(probes.fileSha256("../outside.md")).rejects.toThrow("outside the repository");
  });

  it("gives the anchor check the verdicts of PR 865's incident", async () => {
    const forge = gh({
      [`repos/${REPO}/pulls/865`]: pull("open", "ca2f5721c00"),
      [`repos/${REPO}/compare/e8fb9354a...ca2f5721c00`]: "diverged\n",
    });
    const check = createAnchorChecker({
      probes: createAnchorProbes({
        repositoryRoot: await repository(),
        readPlanLedger: noPlan,
        gh: forge.run,
      }),
      now: () => 1_000,
    });
    const [state] = await check([
      { kind: "pull_request", repository: REPO, number: 865, commit: "e8fb9354a" },
    ]);
    expect(state).toMatchObject({
      verdict: "moved",
      now: { pullRequest: { head: "ca2f5721c00", commitOnBranch: false } },
    });
  });
});
