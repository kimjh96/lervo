import { createAnchorChecker, type AnchorProbes } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { pollForge, type PolledAnchor } from "../src/forge-poll.js";

const REPO = "kimjh96/lervo";
const rest: AnchorProbes = {
  pullRequest: async () => {
    throw new Error("The poll answers pull requests itself.");
  },
  tag: async () => {
    throw new Error("The poll answers tags itself.");
  },
  planItems: async () => [],
  fileSha256: async () => null,
};
const rollup = (oid: string, state: string | null) => ({
  oid,
  statusCheckRollup: state === null ? null : { state, contexts: { totalCount: 2 } },
});

const polled: PolledAnchor[] = [
  { anchor: { kind: "pull_request", repository: REPO, number: 908 }, comments: true },
  {
    anchor: { kind: "pull_request", repository: REPO, number: 885, commit: "54da14c8b" },
    comments: false,
  },
  { anchor: { kind: "pull_request", repository: "other/repo", number: 3 }, comments: false },
  { anchor: { kind: "tag", name: "v0.79.0" }, comments: false },
  { anchor: { kind: "tag", name: "v0.80.0" }, comments: false },
];

const answer = {
  data: {
    r0: {
      a0: {
        state: "OPEN",
        merged: false,
        headRefOid: "17E1F65C5AA",
        mergeCommit: null,
        headCommit: { nodes: [{ commit: rollup("17e1f65c5aa", "SUCCESS") }] },
        reviews: {
          nodes: [{ id: "PRR_1", createdAt: "2026-12-01T10:00:00Z", viewerDidAuthor: true }],
        },
        comments: {
          nodes: [{ id: "IC_2", createdAt: "2026-12-01T10:01:00Z", viewerDidAuthor: false }],
        },
      },
      a1: {
        state: "OPEN",
        merged: false,
        headRefOid: "99aa00bb11",
        mergeCommit: null,
        headCommit: { nodes: [{ commit: rollup("99aa00bb11", "SUCCESS") }] },
      },
      n1: rollup("54da14c8b20", "PENDING"),
      a3: { target: { oid: "aaaa111", target: { oid: "BBBB222" } } },
      a4: null,
    },
    r1: {
      a2: {
        state: "MERGED",
        merged: true,
        headRefOid: "cccc333",
        mergeCommit: { oid: "DDDD444" },
        headCommit: { nodes: [{ commit: rollup("cccc333", "SUCCESS") }] },
      },
    },
  },
};

describe("one forge poll for every waited anchor", () => {
  it("asks once, and answers the anchor check for every anchor it named", async () => {
    const asked: string[][] = [];
    const poll = await pollForge({
      gh: async (args) => {
        asked.push(args);
        return JSON.stringify(answer);
      },
      repository: REPO,
      polled,
      rest,
    });
    expect(asked).toHaveLength(1);
    const query = asked[0]!.at(-1)!;
    expect(query).toContain(`r0: repository(owner: "kimjh96", name: "lervo")`);
    expect(query).toContain(`n1: object(expression: "54da14c8b")`);
    expect(query).toContain(`a3: ref(qualifiedName: "refs/tags/v0.79.0")`);
    // Only a pull request whose wait reads comments asks for them.
    expect(query.match(/reviews\(/gu)).toHaveLength(1);

    const states = await createAnchorChecker({ probes: poll.probes, now: () => 1 })(
      polled.map(({ anchor }) => anchor),
    );
    const now = (index: number) => states.find((state) => state.anchor === polled[index]!.anchor);
    expect(now(0)).toMatchObject({
      verdict: "current",
      now: {
        pullRequest: {
          state: "open",
          head: "17e1f65c5aa",
          ci: { checkCount: 2, allCompleted: true, conclusion: "success" },
        },
      },
    });
    // A wait on a named commit reads that commit's checks, not the head's.
    expect(now(1)).toMatchObject({
      now: { pullRequest: { ci: { headSha: "54da14c8b20", allCompleted: false } } },
    });
    expect(now(2)).toMatchObject({
      verdict: "closed",
      now: { pullRequest: { state: "merged", mergeCommit: "dddd444" } },
    });
    // A merged pull request's checks are not read.
    expect(now(2)).not.toHaveProperty("now.pullRequest.ci");
    expect(now(3)).toMatchObject({ now: { kind: "tag", commit: "bbbb222" } });
    // A tag the forge does not have names nothing yet.
    expect(now(4)).toBeUndefined();

    const record = { kind: "pull_request", repository: REPO, number: 908 };
    expect(poll.observations).toEqual([
      {
        anchor: record,
        event: "review_commented",
        agentId: null,
        source: "poll",
        occurredAt: "2026-12-01T10:00:00Z",
        forgeId: "PRR_1",
        ownAccount: true,
      },
      {
        anchor: record,
        event: "review_commented",
        agentId: null,
        source: "poll",
        occurredAt: "2026-12-01T10:01:00Z",
        forgeId: "IC_2",
        ownAccount: false,
      },
    ]);
  });

  it("rejects every anchor with the check's reason when the request fails", async () => {
    const failing = (stderr: string, code?: string) =>
      pollForge({
        gh: () => Promise.reject(Object.assign(new Error("gh failed"), { stderr, code })),
        repository: REPO,
        polled,
        rest,
      });
    await expect(failing("", "ENOENT")).rejects.toMatchObject({ reason: "forge_unavailable" });
    await expect(failing("error connecting to api.github.com")).rejects.toMatchObject({
      reason: "forge_unreachable",
    });
  });

  it("decides the other anchors when one alias names nothing and gh exits with an error", async () => {
    const twoPulls: PolledAnchor[] = [
      { anchor: { kind: "pull_request", repository: REPO, number: 9999999 }, comments: false },
      { anchor: { kind: "pull_request", repository: REPO, number: 923 }, comments: false },
    ];
    const printed = JSON.stringify({
      data: {
        r0: {
          a0: null,
          a1: {
            state: "MERGED",
            merged: true,
            headRefOid: "aaaa111",
            mergeCommit: { oid: "bbbb222" },
            headCommit: { nodes: [{ commit: rollup("aaaa111", "SUCCESS") }] },
          },
        },
      },
      errors: [{ type: "NOT_FOUND", path: ["r0", "a0"] }],
    });
    const poll = await pollForge({
      gh: () =>
        Promise.reject(
          Object.assign(new Error("gh exited 1"), {
            stderr: "GraphQL: Could not resolve to a PullRequest with the number of 9999999.",
            stdout: printed,
          }),
        ),
      repository: REPO,
      polled: twoPulls,
      rest,
    });
    const states = await createAnchorChecker({ probes: poll.probes, now: () => 1 })(
      twoPulls.map(({ anchor }) => anchor),
    );
    expect(states).toEqual([
      expect.objectContaining({ verdict: "unverified", reason: "not_found" }),
      expect.objectContaining({
        verdict: "closed",
        now: expect.objectContaining({ pullRequest: expect.objectContaining({ state: "merged" }) }),
      }),
    ]);
  });
});
