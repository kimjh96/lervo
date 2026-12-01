import { openProjectStorage } from "@lervo/project-storage";
import { agentMemoryItemId, type Anchor, type AnchorState } from "@lervo/repository-knowledge";
import { checkCommitmentGate } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { takeCommitmentGateCarry } from "../src/commitment-gate-state.js";
import { commitmentNoticesPath, takeCommitmentNotices } from "../src/commitment-notices.js";
import { providerSessionDigest } from "../src/hosted-session-events.js";
import {
  defaultCommitmentGatePorts,
  gateCommitmentsAtStop,
  type CommitmentGatePorts,
} from "../src/terminal-commitment-gate.js";
import {
  CONVERSATION,
  caller,
  memory,
  repository,
  run,
  useCommitmentFixture,
} from "./agent-commitment-fixture.js";

useCommitmentFixture();

const SESSION = "0f8a2c1e-9b7d-4e3f-8a6b-5c4d3e2f1a0b";
type PullRequestState = "open" | "merged" | "closed" | "unverified";

/** The gate's ports with the forge stood in for: each pull request in the state `forge` names. */
function ports(
  environment: NodeJS.ProcessEnv,
  forge: Record<number, PullRequestState> = {},
  overrides: Partial<CommitmentGatePorts> = {},
): CommitmentGatePorts {
  const real = defaultCommitmentGatePorts(environment);
  const state = (anchor: Anchor): AnchorState => {
    const number = anchor.kind === "pull_request" ? anchor.number : 0;
    const value = forge[number] ?? "open";
    if (value === "unverified")
      return { verdict: "unverified", anchor, reason: "forge_unreachable", checkedAtMs: 0 };
    return {
      verdict: value === "open" ? "current" : "closed",
      anchor,
      now: {
        kind: "pull_request",
        pullRequest: { state: value, head: "a".repeat(40), commitOnBranch: null },
      },
      checkedAtMs: 0,
    };
  };
  return {
    ...real,
    check: (storage, _project, input) =>
      checkCommitmentGate({
        storage,
        agentId: input.agentId,
        checkAnchors: async (anchors) => anchors.map(state),
        checkEvidence: async () => ({ verdict: "verified" }),
        resumed: () => false,
        now: input.now,
      }),
    ...overrides,
  };
}

function stop(
  root: string,
  environment: NodeJS.ProcessEnv,
  stopHookActive: boolean,
  gatePorts: CommitmentGatePorts = ports(environment),
) {
  return gateCommitmentsAtStop(
    {
      root,
      executionRoot: root,
      provider: "claude",
      providerSessionId: SESSION,
      stopHookActive,
      environment,
      now: new Date(),
    },
    gatePorts,
  );
}

async function recorded(root: string, type: string) {
  const storage = await openProjectStorage(root);
  try {
    return storage.events.list({ types: [type] }).map((event) => event.payload);
  } finally {
    await storage.close();
  }
}

async function add(root: string, environment: NodeJS.ProcessEnv, subject: string, pr = 1) {
  const added = await run(
    root,
    ["add", "--subject", subject, "--closes-on", `pr:o/r#${pr}`],
    environment,
  );
  expect(added.code).toBe(0);
}

describe("the Stop gate on an agent's commitments (ADR-0695 part 1)", () => {
  it("refuses naming each commitment, then ends the fourth Stop as unfinished for the lead", async () => {
    const { root, juno } = await repository();
    const session = caller(juno);
    await add(root, session, "release/0.78");
    await add(root, session, "review/886");
    const items = [agentMemoryItemId(juno, "release/0.78"), agentMemoryItemId(juno, "review/886")];
    for (const [refusal, active] of [
      [1, false],
      [2, true],
      [3, true],
    ] as const) {
      const answer = await stop(root, session, active);
      expect(answer.blockReason).toContain(`(${refusal} of 3)`);
      for (const item of items) expect(answer.blockReason).toContain(item);
      expect(answer.blockReason).toContain("release/0.78");
      expect(answer.blockReason).toContain("lervo agent commitment wait <item>");
    }
    const fourth = await stop(root, session, true);
    expect(fourth.blockReason).toBeNull();
    expect(fourth.systemMessage).toContain("after 3 refusals");
    const digest = providerSessionDigest("claude", SESSION);
    const gated = await recorded(root, "agent.commitment.gated");
    expect(gated.map((payload) => payload.refusal)).toEqual([1, 2, 3]);
    expect(gated[0]).toMatchObject({ agentId: juno, providerSessionDigest: digest });
    expect([...(gated[0]!.itemIds as string[])].sort()).toEqual([...items].sort());
    // Identifiers and times only: never the commitment's text or the session's UUID.
    expect(JSON.stringify(gated)).not.toContain(SESSION);
    expect(JSON.stringify(gated)).not.toContain("release/0.78");
    const unfinished = await recorded(root, "agent.commitment.unfinished");
    expect(unfinished).toHaveLength(1);
    expect(unfinished[0]).toMatchObject({ agentId: juno, providerSessionDigest: digest });
    const notices = await takeCommitmentNotices(commitmentNoticesPath(session), juno, CONVERSATION);
    expect(notices).toMatchObject([{ code: "commitment_unfinished", agentId: juno }]);
    // A new turn's first Stop counts from zero again.
    expect((await stop(root, session, false)).blockReason).toContain("(1 of 3)");
  });

  it("lets a turn end while its commitment waits on an event that has not happened", async () => {
    const { root, juno } = await repository();
    const session = caller(juno);
    await add(root, session, "merge/886", 886);
    expect(
      (
        await run(
          root,
          ["wait", "merge/886", "--on", "pr_merged", "--anchor", "pr:o/r#886"],
          session,
        )
      ).code,
    ).toBe(0);
    expect(await stop(root, session, false, ports(session, { 886: "open" }))).toEqual({
      blockReason: null,
      systemMessage: null,
    });
    expect(await recorded(root, "agent.commitment.gated")).toEqual([]);
  });

  it("refuses before done, wait, and hand in the same turn, and lets the turn end after each", async () => {
    const { root, commit, juno, orin } = await repository();
    const session = caller(juno);
    const steps: [string, string[]][] = [
      ["work/done", ["done", "work/done", "--evidence", `commit:${commit}`]],
      ["work/wait", ["wait", "work/wait", "--on", "room_answered", "--anchor", orin]],
      ["work/hand", ["hand", "work/hand", "--to", orin]],
    ];
    for (const [subject, command] of steps) {
      await add(root, session, subject);
      const refused = await stop(root, session, false);
      expect(refused.blockReason, subject).toContain(agentMemoryItemId(juno, subject));
      expect((await run(root, command, session)).code, subject).toBe(0);
      expect((await stop(root, session, true)).blockReason, subject).toBeNull();
    }
    expect(await memory(root, orin)).toMatchObject([{ subject: "work/hand", kind: "commitment" }]);
  });

  it("closes a commitment whose merge already landed as a result instead of refusing", async () => {
    const { root, juno } = await repository();
    const session = caller(juno);
    await add(root, session, "merge/901", 901);
    const answer = await stop(root, session, false, ports(session, { 901: "merged" }));
    expect(answer.blockReason).toBeNull();
    expect(await memory(root, juno)).toMatchObject([{ subject: "merge/901", kind: "result" }]);
    expect(await recorded(root, "agent.commitment.gated")).toEqual([]);
  });

  it("names every unchecked wait at each allowed Stop and carries them to the next prompt", async () => {
    const { root, juno } = await repository();
    const session = caller(juno);
    for (const [subject, pr] of [
      ["merge/1", 11],
      ["merge/2", 12],
    ] as const) {
      await add(root, session, subject, pr);
      await run(root, ["wait", subject, "--on", "pr_merged", "--anchor", `pr:o/r#${pr}`], session);
    }
    const forge = ports(session, { 11: "unverified", 12: "unverified" });
    for (let turn = 0; turn < 2; turn++) {
      const answer = await stop(root, session, false, forge);
      expect(answer.blockReason).toBeNull();
      expect(answer.systemMessage).toContain("merge/1");
      expect(answer.systemMessage).toContain("merge/2");
      expect(answer.systemMessage).toContain("forge_unreachable");
    }
    const carried = await takeCommitmentGateCarry(root, SESSION);
    expect(carried).toContain("merge/1");
    expect(carried).toContain("merge/2");
    expect(await takeCommitmentGateCarry(root, SESSION)).toBeNull();
  });

  it("ends the turn unchecked and visible when the store or its own count cannot be read", async () => {
    const { root, juno } = await repository();
    const session = caller(juno);
    const unreadable = ports(
      session,
      {},
      {
        openStore: async () => {
          throw new Error("disk I/O error");
        },
      },
    );
    const answer = await stop(root, session, false, unreadable);
    expect(answer.blockReason).toBeNull();
    expect(answer.systemMessage).toContain("store_unreadable");
    await add(root, session, "work/a");
    const countless = ports(
      session,
      {},
      {
        writeState: async () => {
          throw new Error("read-only file system");
        },
      },
    );
    expect((await stop(root, session, false, countless)).blockReason).toBeNull();
    expect(await recorded(root, "agent.commitment.gate_unchecked")).toMatchObject([
      { agentId: juno, reason: "store_unreadable" },
      { agentId: juno, reason: "gate_state_unavailable" },
    ]);
    const notices = await takeCommitmentNotices(commitmentNoticesPath(session), juno, CONVERSATION);
    expect(notices.map((notice) => [notice.code, notice.reason])).toEqual([
      ["commitment_gate_unchecked", "store_unreadable"],
      ["commitment_gate_unchecked", "gate_state_unavailable"],
    ]);
  });

  it("is off below schema 21 and for the owner's own terminal, recording nothing", async () => {
    const below = await repository(20);
    const session = caller(below.juno);
    expect(await stop(below.root, session, false)).toEqual({
      blockReason: null,
      systemMessage: null,
    });
    expect(await recorded(below.root, "agent.commitment.gate_unchecked")).toEqual([]);
    const { root, juno } = await repository();
    await add(root, caller(juno), "work/a");
    const owner = { ...caller(juno), LERVO_AGENT_ID: undefined };
    expect(await stop(root, owner, false)).toEqual({ blockReason: null, systemMessage: null });
    expect(await recorded(root, "agent.commitment.gated")).toEqual([]);
  });
});
