import { describe, expect, it } from "vitest";

import {
  type Anchor,
  AnchorProbeError,
  type AnchorProbes,
  createAnchorChecker,
  findAnchors,
  type PlanItem,
  type PullRequestNow,
} from "../src/index.js";

const REPO = "kimjh96/lervo";

function planItem(itemId: string, state: PlanItem["state"], supersededBy?: string): PlanItem {
  return {
    itemId,
    parentId: null,
    kind: "plan",
    title: "t",
    state,
    source: {
      origin: "agent_command",
      provider: null,
      sessionDigest: null,
      transcriptOffset: null,
    },
    capturedAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    closed:
      state === "done" || state === "cancelled" || state === "superseded"
        ? {
            reason: "closed for the test",
            evidence: [],
            supersededBy: supersededBy ?? null,
            closedAt: "2026-12-01T00:00:00.000Z",
          }
        : null,
  };
}

function probes(overrides: Partial<AnchorProbes> = {}): AnchorProbes & { asked: string[] } {
  const asked: string[] = [];
  const pulls: Record<number, PullRequestNow | null> = {
    865: { state: "open", head: "ca2f5721c0000000", commitOnBranch: false },
    866: {
      state: "merged",
      head: "2b077161b0000000",
      mergeCommit: "bf06749bd",
      commitOnBranch: null,
    },
    734: null,
  };
  const plan = [
    planItem("pli_b0fbb2e05cd5649f956c1191", "in_progress"),
    planItem("pli_aaaa11110000000000000000", "superseded", "pli_bbbb22220000000000000000"),
    planItem("pli_cccc33330000000000000000", "done"),
    planItem("pli_dddd44440000000000000000", "open"),
    planItem("pli_dddd44449999999999999999", "open"),
  ];
  return {
    asked,
    pullRequest: async (_repository, number) => {
      asked.push(`pr:${number}`);
      return pulls[number] ?? null;
    },
    planItems: async (prefix) => plan.filter((item) => item.itemId.startsWith(prefix)),
    tag: async (name) => (name === "v0.75.2" ? "abc1234000" : null),
    fileSha256: async (path) => (path === "a.md" ? "h1" : null),
    ...overrides,
  };
}

const pr = (number: number, commit?: string, bare?: true): Anchor => ({
  kind: "pull_request",
  repository: REPO,
  number,
  ...(commit === undefined ? {} : { commit }),
  ...(bare === undefined ? {} : { bare }),
});

describe("checking anchors against live state", () => {
  it("tells current, moved, and closed for each kind", async () => {
    const check = createAnchorChecker({ probes: probes(), now: () => 1_000 });
    const states = await check([
      pr(865, "ca2f5721c"),
      pr(865, "e8fb9354a"),
      pr(866),
      { kind: "plan_item", itemId: "pli_b0fbb2e0" },
      { kind: "plan_item", itemId: "pli_aaaa1111" },
      { kind: "plan_item", itemId: "pli_cccc3333" },
      { kind: "tag", name: "v0.75.2", commit: "abc1234" },
      { kind: "tag", name: "v0.75.2", commit: "fff0000" },
      { kind: "tag", name: "v0.70.0", commit: "abc1234" },
      { kind: "file", path: "a.md", sha256: "h1" },
      { kind: "file", path: "a.md", sha256: "h0" },
      { kind: "file", path: "gone.md", sha256: "h1" },
    ]);
    expect(states.map((state) => state.verdict)).toEqual([
      "current",
      "moved",
      "closed",
      "current",
      "moved",
      "closed",
      "current",
      "moved",
      "closed",
      "current",
      "moved",
      "closed",
    ]);
    // A force-pushed head: the named commit is not on the branch any more.
    expect(states[1]).toMatchObject({
      now: {
        kind: "pull_request",
        pullRequest: { head: "ca2f5721c0000000", commitOnBranch: false },
      },
    });
    expect(states[4]).toMatchObject({ now: { supersededBy: "pli_bbbb22220000000000000000" } });
  });

  it("leaves out what names nothing, and never passes what it could not resolve", async () => {
    const check = createAnchorChecker({ probes: probes(), now: () => 1_000 });
    const states = await check([
      pr(734, undefined, true),
      pr(734),
      { kind: "tag", name: "v9.9.9" },
      { kind: "plan_item", itemId: "pli_dddd4444" },
      { kind: "plan_item", itemId: "pli_eeee5555" },
    ]);
    // A bare #734 is an issue and a version string with no tag is text: both are left out.
    expect(states.map((state) => [state.verdict, "reason" in state ? state.reason : null])).toEqual(
      [
        ["unverified", "not_found"],
        ["unverified", "ambiguous"],
        ["unverified", "not_found"],
      ],
    );
  });

  it("reports a forge it cannot use, and an unnamed probe failure, as unverified", async () => {
    const check = createAnchorChecker({
      probes: probes({
        pullRequest: () => Promise.reject(new AnchorProbeError("forge_unavailable")),
        tag: () => Promise.reject(new Error("git failed")),
      }),
      now: () => 1_000,
    });
    const states = await check([pr(865), { kind: "tag", name: "v0.75.2" }]);
    expect(states).toMatchObject([
      { verdict: "unverified", reason: "forge_unavailable" },
      { verdict: "unverified", reason: "unreadable" },
    ]);
  });

  it("gives up on a probe at its limit, and reuses that verdict while it is fresh", async () => {
    let clock = 1_000;
    const hanging = probes({ pullRequest: () => new Promise<never>(() => undefined) });
    const check = createAnchorChecker({
      probes: hanging,
      now: () => clock,
      probeLimitMs: 20,
      callLimitMs: 40,
      cacheMs: 60_000,
    });
    expect(await check([pr(865)])).toMatchObject([{ verdict: "unverified", reason: "timeout" }]);
    // Within the cache's time the outage costs nothing more; after it, the forge is asked again.
    const answering = probes();
    const reuse = createAnchorChecker({ probes: answering, now: () => clock, cacheMs: 60_000 });
    await reuse([pr(865)]);
    clock += 30_000;
    await reuse([pr(865)]);
    expect(answering.asked).toEqual(["pr:865"]);
    clock += 30_000;
    await reuse([pr(865)]);
    expect(answering.asked).toEqual(["pr:865", "pr:865"]);
  });

  it("finds a tag made after a check that found nothing, once the cache time passed", async () => {
    let clock = 1_000;
    let tagged = false;
    const check = createAnchorChecker({
      probes: probes({ tag: async () => (tagged ? "abc1234000" : null) }),
      now: () => clock,
      cacheMs: 60_000,
    });
    expect(await check([{ kind: "tag", name: "v0.77.0" }])).toEqual([]);
    tagged = true;
    clock += 59_000;
    expect(await check([{ kind: "tag", name: "v0.77.0" }])).toEqual([]);
    clock += 1_000;
    expect(await check([{ kind: "tag", name: "v0.77.0" }])).toMatchObject([{ verdict: "current" }]);
  });

  it("never keeps the early timeout of a call that had little time left", async () => {
    let clock = 1_000;
    const slow = probes({
      pullRequest: () =>
        new Promise((resolve) =>
          setTimeout(() => resolve({ state: "open", head: "ca2f5721c", commitOnBranch: null }), 40),
        ),
    });
    const hurried = createAnchorChecker({ probes: slow, now: () => clock, callLimitMs: 10 });
    expect(await hurried([pr(865)])).toMatchObject([{ verdict: "unverified", reason: "timeout" }]);
    // The probe kept running under its own limit, so a later call gets its verdict.
    await new Promise((resolve) => setTimeout(resolve, 60));
    clock += 1_000;
    expect(await hurried([pr(865)])).toMatchObject([{ verdict: "current" }]);
  });

  it("shares one probe between calls made at once", async () => {
    const counted = probes();
    const check = createAnchorChecker({ probes: counted, now: () => 1_000 });
    await Promise.all([check([pr(865)]), check([pr(865)]), check([pr(865)])]);
    expect(counted.asked).toEqual(["pr:865"]);
  });

  it("checks each distinct anchor once, and at most 16 per call", async () => {
    const counted = probes();
    const check = createAnchorChecker({ probes: counted, now: () => 1_000 });
    const many = Array.from({ length: 18 }, (_, index) => pr(1_000 + index));
    const states = await check([pr(865), pr(865), ...many]);
    expect(counted.asked.filter((ask) => ask === "pr:865")).toHaveLength(1);
    expect(
      states.filter((state) => "reason" in state && state.reason === "over_limit"),
    ).toHaveLength(3);
  });
});

describe("finding anchors in a message", () => {
  it("finds pull requests, the commit a paragraph names, plan items, and tags", () => {
    const text = [
      "Head `e8fb9354a`: carry memory between hosts. Review PR #865 again.",
      "",
      "#865 is still at `d91cd4b92`, and #867 waits on Eren.",
      "",
      "See https://github.com/kimjh96/lervo/pull/870 and pli_b0fbb2e05cd5649f956c1191, for v0.75.2.",
    ].join("\n");
    expect(findAnchors(text, REPO)).toEqual([
      pr(865, "e8fb9354a"),
      pr(865, undefined, true),
      pr(867, undefined, true),
      pr(870),
      { kind: "plan_item", itemId: "pli_b0fbb2e05cd5649f956c1191" },
      { kind: "tag", name: "v0.75.2" },
    ]);
  });

  it("ignores code blocks, numbers in backticks, other repositories, and longer versions", () => {
    const text = [
      "PR #12 builds on `1234567`.",
      "",
      "```",
      "PR #99 head abcdef0 pli_ffffffff",
      "```",
      "",
      "github.com/other/repo/pull/5 and v1.2.3-rc.1 and v1.2.3.4",
      "",
      "```",
      "PR #77 in a fence that never closes",
    ].join("\n");
    expect(findAnchors(text, REPO)).toEqual([pr(12)]);
  });
});
