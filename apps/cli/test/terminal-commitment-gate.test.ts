import { randomUUID } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { openKnowledgeStoreStorage, openProjectStorage } from "@lervo/project-storage";
import { agentMemoryItemId, type Anchor, type AnchorState } from "@lervo/repository-knowledge";
import { checkCommitmentGate, readAgentMemory } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import {
  recordCommitmentGateEvent,
  recordPendingCommitmentGateEvents,
} from "../src/agent-commitment-events.js";
import { CapturedWake, type CapturedWakePorts } from "../src/captured-wake.js";
import { capturedWakeCheck, residentCapturedWake } from "../src/captured-wake-resident.js";
import { beginCommitmentGateTurn, readCommitmentGateState } from "../src/commitment-gate-state.js";
import {
  commitmentGateAttentionItems,
  readCommitmentGateAttention,
} from "../src/commitment-gate-attention.js";
import { answersDelivered } from "../src/commitment-wait-inputs.js";
import { commitmentNoticesPath, takeCommitmentNotices } from "../src/commitment-notices.js";
import { HOSTED_LAUNCH_FILE_BYTES, hostedLaunchRecordsPath } from "../src/hosted-launch-records.js";
import { providerSessionDigest } from "../src/hosted-session-events.js";
import { recordRoomEvents } from "../src/room-events.js";
import type { ParsedTerminalHookInput } from "../src/terminal-hook-contract.js";
import { parseTerminalHookIngress } from "../src/terminal-hook-input.js";
import {
  defaultCommitmentGatePorts,
  gateCommitmentsAtStop,
  type CommitmentGatePorts,
} from "../src/terminal-commitment-gate.js";
import {
  CONVERSATION,
  caller,
  captureCommitment,
  commitmentStateDirectory,
  launchSession,
  sessionOf,
  memory,
  repository,
  run,
  useCommitmentFixture,
} from "./agent-commitment-fixture.js";

useCommitmentFixture();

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
    check: (storage, project, input) =>
      checkCommitmentGate({
        storage,
        agentId: input.agentId,
        checkAnchors: async (anchors) => anchors.map(state),
        checkEvidence: async () => ({ verdict: "verified" }),
        answers: answersDelivered(project),
        now: input.now,
      }),
    ...overrides,
  };
}

/**
 * A `Stop` of the session `environment` names. Its agent comes from that session's launch record;
 * the environment is otherwise the hook process's, which for a served `Stop` is the server's.
 */
function stop(
  root: string,
  environment: NodeJS.ProcessEnv,
  turnId: string | null = null,
  gatePorts: CommitmentGatePorts = ports(environment),
  provider: "claude" | "codex" = "claude",
) {
  return gateCommitmentsAtStop(
    {
      root,
      executionRoot: root,
      provider,
      providerSessionId:
        environment.CLAUDE_CODE_SESSION_ID ?? environment.CODEX_THREAD_ID ?? "no-session",
      providerTurnId: turnId,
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

/** The content hash of an item's current version. */
async function contentHashOf(root: string, itemId: string) {
  const storage = await openKnowledgeStoreStorage(root, { home: commitmentStateDirectory() });
  try {
    return (await readAgentMemory(storage, null)).entries.find((stored) => stored.itemId === itemId)
      ?.contentHash;
  } finally {
    await storage.close();
  }
}

/** The resident's captured-wake ports on `root`, with the room stood in for: no turn runs. */
function wakePorts(
  root: string,
  delivered: { itemId: string; deliveryId: string }[],
): CapturedWakePorts {
  return {
    ...residentCapturedWake(),
    repositories: async () => [root],
    repositoryOf: async () => root,
    report: () => undefined,
    schedule: () => () => undefined,
    newId: () => randomUUID(),
    watchQueue: () => () => undefined,
    running: async () => false,
    deliver: async (commitment, _message, deliveryId) => {
      delivered.push({ itemId: commitment.itemId, deliveryId });
      return true;
    },
  };
}

async function add(root: string, environment: NodeJS.ProcessEnv, subject: string, pr = 1) {
  const added = await run(
    root,
    ["add", "--subject", subject, "--closes-on", `pr:o/r#${pr}`],
    environment,
  );
  expect(added.code, JSON.stringify(added.output)).toBe(0);
}

describe("the Stop gate on an agent's commitments (ADR-0696 part 1)", () => {
  it("refuses naming each commitment, then ends the fourth Stop as unfinished for the lead", async () => {
    const { root, juno } = await repository();
    const session = caller(juno);
    await add(root, session, "release/0.78");
    await add(root, session, "review/886");
    const items = [agentMemoryItemId(juno, "release/0.78"), agentMemoryItemId(juno, "review/886")];
    // No `stop_hook_active` is read: the count is the gate's own, per session and turn.
    for (const refusal of [1, 2, 3]) {
      const answer = await stop(root, session);
      expect(answer.blockReason).toContain(`(${refusal} of 3)`);
      for (const item of items) expect(answer.blockReason).toContain(item);
      expect(answer.blockReason).toContain("release/0.78");
      expect(answer.blockReason).toContain("lervo agent commitment wait <item>");
    }
    const fourth = await stop(root, session);
    expect(fourth.blockReason).toBeNull();
    expect(fourth.systemMessage).toContain("after 3 refusals");
    const digest = providerSessionDigest("claude", sessionOf(juno));
    const gated = await recorded(root, "agent.commitment.gated");
    expect(gated.map((payload) => payload.refusal)).toEqual([1, 2, 3]);
    expect(gated[0]).toMatchObject({ agentId: juno, providerSessionDigest: digest });
    expect([...(gated[0]!.itemIds as string[])].sort()).toEqual([...items].sort());
    // Identifiers and times only: never the commitment's text or the session's UUID.
    expect(JSON.stringify(gated)).not.toContain(sessionOf(juno));
    expect(JSON.stringify(gated)).not.toContain("release/0.78");
    const unfinished = await recorded(root, "agent.commitment.unfinished");
    expect(unfinished).toHaveLength(1);
    expect(unfinished[0]).toMatchObject({ agentId: juno, providerSessionDigest: digest });
    const notices = await takeCommitmentNotices(commitmentNoticesPath(session), juno, CONVERSATION);
    expect(notices).toMatchObject([{ code: "commitment_unfinished", agentId: juno }]);
    // The next prompt begins a new turn, whose first Stop counts from one again.
    await beginCommitmentGateTurn(root, sessionOf(juno));
    expect((await stop(root, session)).blockReason).toContain("(1 of 3)");
  });

  it("lets a turn end while its commitment waits on a teammate's answer", async () => {
    const { root, juno, orin } = await repository();
    const session = caller(juno);
    await add(root, session, "merge/886", 886);
    const waited = await run(
      root,
      ["wait", "merge/886", "--on", "room_answered", "--from", orin],
      session,
    );
    expect(waited.code).toBe(0);
    expect(await stop(root, session, null, ports(session, { 886: "open" }))).toEqual({
      blockReason: null,
      systemMessage: null,
    });
    expect(await recorded(root, "agent.commitment.gated")).toEqual([]);
  });

  it("refuses the turn once the awaited teammate's answer reached the holder", async () => {
    const { root, juno, orin } = await repository();
    const session = caller(juno);
    await add(root, session, "merge/886", 886);
    const wait = ["wait", "merge/886", "--on", "room_answered", "--from", orin];
    expect((await run(root, wait, session)).code).toBe(0);
    const message = async (fromAgentId: string, digit: string) => {
      const mentionId = `mnt_${digit.repeat(24)}`;
      const occurredAt = new Date(Date.now() + 1_000).toISOString();
      const outcome = await recordRoomEvents(root, [
        {
          type: "room.mention.recorded",
          payload: {
            workspaceId: CONVERSATION,
            mentionId,
            fromAgentId,
            toAgentId: juno,
            depth: 1,
            occurredAt,
          },
        },
        {
          type: "room.mention.delivered",
          payload: {
            mentionId,
            providerSessionDigest: providerSessionDigest("claude", sessionOf(juno)),
            occurredAt,
          },
        },
      ]);
      expect(outcome).toBe("recorded");
    };
    // Another teammate's message leaves the wait; the awaited one's ends it.
    await message(`agt_${"f".repeat(24)}`, "1");
    expect((await stop(root, session)).blockReason).toBeNull();
    await message(orin, "2");
    expect((await stop(root, session)).blockReason).toContain("merge/886");
  });

  // ADR-0699: a wait CLI 0.80.0 stored on GitHub is never lost, and never waited on again.
  it("wakes the holder of a stored GitHub wait once, however old, and refuses its turn until it is settled", async () => {
    const { root, juno, orin } = await repository();
    const session = caller(juno);
    await captureCommitment(root, juno, "merge/886", {
      waitsOn: {
        event: "pr_merged",
        anchor: { kind: "pull_request", repository: "o/r", number: 886 },
        fromAgentId: null,
        conversationId: null,
        since: "2026-11-01T00:00:00.000Z",
      },
      recordedAt: new Date("2026-11-01T00:00:00.000Z"),
    });
    const item = agentMemoryItemId(juno, "merge/886");
    const delivered: { itemId: string; deliveryId: string }[] = [];
    for (let look = 0; look < 2; look += 1) {
      const wake = new CapturedWake(wakePorts(root, delivered));
      await wake.start();
      await wake.look();
    }
    expect(delivered.map((each) => each.itemId)).toEqual([item]);
    const refused = await stop(root, session);
    expect(refused.blockReason).toContain(
      `merge/886 (${item}): waited on pr_merged PR #886, no longer watched`,
    );
    const wait = ["wait", "merge/886", "--on", "room_answered", "--from", orin];
    expect((await run(root, wait, session)).code).toBe(0);
    expect((await stop(root, session)).blockReason).toBeNull();
  });

  it("refuses before done, wait, and hand in the same turn, and lets the turn end after each", async () => {
    const { root, commit, juno, orin } = await repository();
    const session = caller(juno);
    const steps: [string, string[]][] = [
      ["work/done", ["done", "work/done", "--evidence", `commit:${commit}`]],
      ["work/wait", ["wait", "work/wait", "--on", "room_answered", "--from", orin]],
      ["work/hand", ["hand", "work/hand", "--to", orin]],
    ];
    for (const [subject, command] of steps) {
      await add(root, session, subject);
      const refused = await stop(root, session);
      expect(refused.blockReason, subject).toContain(agentMemoryItemId(juno, subject));
      expect((await run(root, command, session)).code, subject).toBe(0);
      expect((await stop(root, session)).blockReason, subject).toBeNull();
    }
    expect(await memory(root, orin)).toMatchObject([{ subject: "work/hand", kind: "commitment" }]);
  });

  it("closes a commitment whose merge already landed as a result instead of refusing", async () => {
    const { root, juno } = await repository();
    const session = caller(juno);
    await add(root, session, "merge/901", 901);
    const answer = await stop(root, session, null, ports(session, { 901: "merged" }));
    expect(answer.blockReason).toBeNull();
    expect(await memory(root, juno)).toMatchObject([{ subject: "merge/901", kind: "result" }]);
    expect(await recorded(root, "agent.commitment.gated")).toEqual([]);
  });

  // The stall of 2026-12-02: capture runs in the resident after the turn's Stop passed, so a
  // commitment it finds with no wait reaches no gate until something starts the holder's next turn.
  // The captured wake starts that turn, once per item version, between the capture and the `stop`.
  it("replays the stall: a commitment captured after Stop, with no wait, wakes its holder once", async () => {
    const { root, juno, orin } = await repository();
    const session = caller(juno);
    expect(await stop(root, session)).toEqual({ blockReason: null, systemMessage: null });
    await captureCommitment(root, juno, "parser/merge");
    // Waiting on an answer: the room router starts that turn, so the gate lets it rest.
    await captureCommitment(root, juno, "parser/review", {
      waitsOn: {
        event: "room_answered",
        anchor: null,
        fromAgentId: orin,
        conversationId: CONVERSATION,
        since: new Date().toISOString(),
      },
    });
    expect(await memory(root, juno)).toMatchObject([
      { subject: "parser/review", source: { origin: "turn_capture" } },
      { subject: "parser/merge", source: { origin: "turn_capture" }, waitsOn: null },
    ]);
    expect(await recorded(root, "agent.commitment.gated")).toEqual([]);
    // The wake: exactly one record and one delivery, for parser/merge at its captured version.
    const merge = agentMemoryItemId(juno, "parser/merge");
    const delivered: { itemId: string; deliveryId: string }[] = [];
    const wake = new CapturedWake(wakePorts(root, delivered));
    await wake.start();
    await wake.look();
    const woken = await recorded(root, "agent.commitment.woken");
    expect(woken).toEqual([
      expect.objectContaining({
        agentId: juno,
        itemId: merge,
        contentHash: await contentHashOf(root, merge),
      }),
    ]);
    expect(delivered).toEqual([{ itemId: merge, deliveryId: woken[0]!.deliveryId }]);
    // A second look, and a resident that started again, wake no one for the same version.
    await wake.look();
    const restarted = new CapturedWake(wakePorts(root, delivered));
    await restarted.start();
    await restarted.look();
    expect(await recorded(root, "agent.commitment.woken")).toHaveLength(1);
    expect(delivered).toHaveLength(1);
    await beginCommitmentGateTurn(root, sessionOf(juno));
    const next = await stop(root, session);
    expect(next.blockReason).toContain("(1 of 3)");
    expect(next.blockReason).toContain(merge);
    expect(next.blockReason).not.toContain(agentMemoryItemId(juno, "parser/review"));
    expect(next.blockReason).toContain("lervo agent commitment withdraw <item>");
    // The woken turn finds it was no commitment: withdrawing it lets the next Stop end the turn.
    const withdrawn = await run(root, ["withdraw", "parser/merge"], session);
    expect(withdrawn.code, JSON.stringify(withdrawn.output)).toBe(0);
    expect(await memory(root, juno)).toContainEqual(
      expect.objectContaining({
        subject: "parser/merge",
        kind: "decision",
        text: "Withdrawn: not a commitment.",
      }),
    );
    expect((await stop(root, session)).blockReason).toBeNull();
    await wake.look();
    expect(delivered).toHaveLength(1);
  });

  // Orin on #934: the wake never undoes the gate's bound, at any version.
  it("wakes no one for an item a running turn's gate ended unfinished", async () => {
    const { root, juno } = await repository();
    const session = caller(juno);
    // Captured while the holder's turn runs: that turn's Stop meets it and ends unfinished.
    await captureCommitment(root, juno, "parser/merge");
    for (const refusal of [1, 2, 3])
      expect((await stop(root, session)).blockReason).toContain(`(${refusal} of 3)`);
    expect((await stop(root, session)).blockReason).toBeNull();
    expect(await recorded(root, "agent.commitment.unfinished")).toHaveLength(1);
    const delivered: { itemId: string; deliveryId: string }[] = [];
    const wake = new CapturedWake(wakePorts(root, delivered));
    await wake.start();
    await wake.look();
    expect(delivered).toEqual([]);
    expect(await recorded(root, "agent.commitment.woken")).toEqual([]);
  });

  it("wakes no one while the unfinished end waits in the marker, or the marker does not read", async () => {
    const { root, juno } = await repository();
    const session = caller(juno);
    await captureCommitment(root, juno, "parser/merge");
    // The event store takes no gate event, so the unfinished end waits in the marker.
    const unavailable = ports(
      session,
      {},
      {
        recordEvent: (at, event) =>
          recordCommitmentGateEvent(at, event, async () => "unavailable" as const),
      },
    );
    for (let refusal = 1; refusal <= 4; refusal++) await stop(root, session, null, unavailable);
    expect(await recorded(root, "agent.commitment.unfinished")).toEqual([]);
    expect(await capturedWakeCheck(root, new Date())).toEqual({ status: "idle" });
    // Recorded at the next gate, it still wakes no one.
    await recordPendingCommitmentGateEvents(root);
    expect(await recorded(root, "agent.commitment.unfinished")).toHaveLength(1);
    expect(await capturedWakeCheck(root, new Date())).toEqual({ status: "idle" });
    // A marker that does not read may hold such an end: the look cannot tell, and says so.
    const marker = resolve(root, ".lervo/state/knowledge/agent-memory/gate/pending-events.json");
    const unreadable = { status: "unreadable", reason: "records_unreadable" };
    for (const bytes of ["{ not json", "null", "{}"]) {
      await writeFile(marker, bytes);
      expect(await capturedWakeCheck(root, new Date())).toEqual(unreadable);
    }
  });

  it("wakes no one for a new version of an item a woken turn ended unfinished, until it leaves", async () => {
    const { root, juno } = await repository();
    const session = caller(juno);
    const merge = agentMemoryItemId(juno, "parser/merge");
    await captureCommitment(root, juno, "parser/merge");
    const delivered: { itemId: string; deliveryId: string }[] = [];
    const wake = new CapturedWake(wakePorts(root, delivered));
    await wake.start();
    await wake.look();
    expect(delivered.map(({ itemId }) => itemId)).toEqual([merge]);
    // The woken turn only restates the work, so its gate ends it unfinished.
    await beginCommitmentGateTurn(root, sessionOf(juno));
    for (let refusal = 1; refusal <= 4; refusal++) await stop(root, session);
    expect(await recorded(root, "agent.commitment.unfinished")).toHaveLength(1);
    // Its capture writes the subject again: a new version, which still wakes no one.
    await captureCommitment(root, juno, "parser/merge", {
      recordedAt: new Date(Date.now() + 60_000),
      turn: "woken",
    });
    const restarted = new CapturedWake(wakePorts(root, delivered));
    await restarted.start();
    await restarted.look();
    expect(delivered).toHaveLength(1);
    // Once it leaves the actionable state (withdrawn), a later capture wakes its holder again.
    const withdrawn = await run(root, ["withdraw", "parser/merge"], session);
    expect(withdrawn.code, JSON.stringify(withdrawn.output)).toBe(0);
    await captureCommitment(root, juno, "parser/merge", {
      recordedAt: new Date(Date.now() + 180_000),
      turn: "later",
    });
    const after = new CapturedWake(wakePorts(root, delivered));
    await after.start();
    await after.look();
    expect(delivered.map(({ itemId }) => itemId)).toEqual([merge, merge]);
  });

  it("names every unchecked wait at each allowed Stop and carries them to the next prompt", async () => {
    const { root, juno, orin } = await repository();
    const session = caller(juno);
    for (const subject of ["merge/1", "merge/2"]) {
      // `hand` copied the wait, and its second write failed: two agents hold one commitment.
      const waitsOn = {
        event: "room_answered",
        anchor: null,
        fromAgentId: `agt_${"f".repeat(24)}`,
        conversationId: CONVERSATION,
        since: "2026-12-01T10:00:00.000Z",
      } as const;
      await captureCommitment(root, juno, subject, { waitsOn });
      await captureCommitment(root, orin, subject, { waitsOn });
    }
    for (let turn = 0; turn < 2; turn++) {
      const answer = await stop(root, session);
      expect(answer.blockReason).toBeNull();
      expect(answer.systemMessage).toContain("merge/1");
      expect(answer.systemMessage).toContain("merge/2");
      expect(answer.systemMessage).toContain("handoff_incomplete");
    }
    const carried = await beginCommitmentGateTurn(root, sessionOf(juno));
    expect(carried).toContain("merge/1");
    expect(carried).toContain("merge/2");
    expect(await beginCommitmentGateTurn(root, sessionOf(juno))).toBeNull();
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
    const answer = await stop(root, session, null, unreadable);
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
    expect((await stop(root, session, null, countless)).blockReason).toBeNull();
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
    expect(await stop(below.root, session)).toEqual({
      blockReason: null,
      systemMessage: null,
    });
    expect(await recorded(below.root, "agent.commitment.gate_unchecked")).toEqual([]);
    const { root, juno } = await repository();
    await add(root, caller(juno), "work/a");
    // A session Lervo did not launch for an agent, even in a process that names one.
    const owner = { ...caller(juno), CLAUDE_CODE_SESSION_ID: "owner-terminal-session" };
    for (let attempt = 0; attempt < 4; attempt++)
      expect(await stop(root, owner)).toEqual({ blockReason: null, systemMessage: null });
    // Not an agent session: no event of any kind, no notice for a lead, and no count kept.
    for (const type of [
      "agent.commitment.gated",
      "agent.commitment.unfinished",
      "agent.commitment.gate_unchecked",
    ])
      expect(await recorded(root, type), type).toEqual([]);
    expect(await takeCommitmentNotices(commitmentNoticesPath(owner), juno, CONVERSATION)).toEqual(
      [],
    );
    expect(await readCommitmentGateState(root, "owner-terminal-session")).toEqual({
      refusals: 0,
      turnId: null,
      carry: [],
    });
  });

  it("gates a served Stop on the session's own agent, never the server's", async () => {
    const { root, juno, orin } = await repository();
    await add(root, caller(orin), "review/908");
    // The context server's process was started from Juno's session and forwards no agent.
    const server: NodeJS.ProcessEnv = { ...caller(juno), CLAUDE_CODE_SESSION_ID: sessionOf(orin) };
    const answer = await stop(root, server);
    expect(answer.blockReason).toContain(agentMemoryItemId(orin, "review/908"));
    expect(await recorded(root, "agent.commitment.gated")).toMatchObject([
      { agentId: orin, providerSessionDigest: providerSessionDigest("claude", sessionOf(orin)) },
    ]);
    // Juno holds nothing, so Juno's own session ends its turn.
    expect((await stop(root, caller(juno))).blockReason).toBeNull();
    // A server whose process names no agent still gates Orin's session.
    const bare = {
      LERVO_USER_STATE_DIRECTORY: server.LERVO_USER_STATE_DIRECTORY,
      CLAUDE_CODE_SESSION_ID: sessionOf(orin),
    };
    expect((await stop(root, bare)).blockReason).toContain("(2 of 3)");
  });

  it("ends each provider's turn on the fourth Stop after Stop continued it, with no prompt between", async () => {
    for (const provider of ["claude", "codex"] as const) {
      const { root, juno } = await repository();
      await launchSession(juno, provider);
      // Each provider names its session in the commands it runs with its own variable.
      const session =
        provider === "codex"
          ? { ...caller(juno), CLAUDE_CODE_SESSION_ID: undefined, CODEX_THREAD_ID: sessionOf(juno) }
          : caller(juno);
      await add(root, session, "work/a");
      // The inputs each adapter's provider sends: the turn's first Stop, then the Stops of the turn
      // a refusal continued. Claude marks those with stop_hook_active; Codex sends its turn_id and
      // no such field. No UserPromptSubmit arrives between them, so nothing resets the count.
      const stopInput = (continued: boolean) =>
        parseTerminalHookIngress(
          JSON.stringify({
            hook_event_name: "Stop",
            session_id: sessionOf(juno),
            ...(provider === "codex"
              ? { turn_id: "turn-1" }
              : continued
                ? { stop_hook_active: true }
                : {}),
            last_assistant_message: "Done.",
          }),
        ) as ParsedTerminalHookInput;
      const answers = [];
      for (let attempt = 0; attempt < 4; attempt++) {
        const input = stopInput(attempt > 0);
        expect(input.providerSessionId, provider).toBe(sessionOf(juno));
        if (provider === "codex") expect(input.stopHookActive, provider).toBe(false);
        answers.push(await stop(root, session, input.providerTurnId, ports(session), provider));
      }
      expect(
        answers.map((answer) => answer.blockReason?.match(/\((\d) of 3\)/u)?.[1] ?? "ended"),
        provider,
      ).toEqual(["1", "2", "3", "ended"]);
      expect(answers[3]!.systemMessage, provider).toContain("after 3 refusals");
      expect(await recorded(root, "agent.commitment.gated"), provider).toHaveLength(3);
      expect(await recorded(root, "agent.commitment.unfinished"), provider).toMatchObject([
        { agentId: juno, itemIds: [agentMemoryItemId(juno, "work/a")] },
      ]);
      // A prompt begins the next turn; a Codex Stop naming another turn counts from one as well.
      if (provider === "codex")
        expect(
          (await stop(root, session, "turn-2", ports(session), provider)).blockReason,
        ).toContain("(1 of 3)");
      else {
        await beginCommitmentGateTurn(root, sessionOf(juno));
        expect((await stop(root, session, null, ports(session), provider)).blockReason).toContain(
          "(1 of 3)",
        );
      }
    }
  }, 30_000);

  it("keeps an event the store could not take and records it at the next gate", async () => {
    const { root, juno } = await repository();
    const session = caller(juno);
    const event = {
      type: "agent.commitment.gated" as const,
      payload: {
        agentId: juno,
        providerSessionDigest: providerSessionDigest("claude", sessionOf(juno)),
        itemIds: [agentMemoryItemId(juno, "work/a")],
        refusal: 1,
        occurredAt: new Date().toISOString(),
      },
    };
    const failed = await recordCommitmentGateEvent(root, event, async () => "unavailable");
    expect(failed).toBe("pending");
    expect(await recorded(root, "agent.commitment.gated")).toEqual([]);
    await recordPendingCommitmentGateEvents(root);
    expect(await recorded(root, "agent.commitment.gated")).toEqual([event.payload]);
    // The marker is empty once recorded, and a repeat records nothing twice.
    await recordPendingCommitmentGateEvents(root);
    expect(await recorded(root, "agent.commitment.gated")).toHaveLength(1);
    // The refusal says the event waits, so a lost record is never silent.
    await add(root, session, "work/a");
    const pending = ports(session, {}, { recordEvent: async () => "pending" });
    expect((await stop(root, session, null, pending)).blockReason).toContain(
      "the next gate records it",
    );
  });

  it("ends the turn unchecked when the launch records do not read, and passes only without them", async () => {
    const { root, juno } = await repository();
    const session = caller(juno);
    await add(root, session, "work/a");
    const path = hostedLaunchRecordsPath(session);
    const records = JSON.parse(await readFile(path, "utf8")) as { records: unknown[] };
    const malformed = {
      ...records,
      records: [
        ...records.records,
        // This session's newest record, malformed: it may still be an agent's session.
        { schemaVersion: 2, sessionId: sessionOf(juno), provider: "claude", agentId: juno },
      ],
    };
    for (const [label, bytes] of [
      ["corrupt", "{ not json"],
      ["oversized", JSON.stringify({ records: [], pad: "x".repeat(HOSTED_LAUNCH_FILE_BYTES) })],
      ["malformed record", JSON.stringify(malformed)],
    ] as const) {
      await writeFile(path, bytes, { mode: 0o600 });
      const answer = await stop(root, session);
      expect(answer.blockReason, label).toBeNull();
      expect(answer.systemMessage, label).toContain("launch_records_unreadable");
    }
    const unchecked = await recorded(root, "agent.commitment.gate_unchecked");
    expect(unchecked).toHaveLength(3);
    for (const payload of unchecked)
      expect(payload).toMatchObject({
        agentId: null,
        reason: "launch_records_unreadable",
        providerSessionDigest: providerSessionDigest("claude", sessionOf(juno)),
      });
    // The owner's attention report names it, since no lead is known to tell.
    const storage = await openProjectStorage(root);
    try {
      expect(
        commitmentGateAttentionItems(readCommitmentGateAttention(storage.events, new Date())),
      ).toMatchObject([{ kind: "commitment_gate_unchecked", count: 3 }]);
    } finally {
      await storage.close();
    }
    // An absent file is no record at all: the owner's own terminal, which passes as before.
    await rm(path);
    expect(await stop(root, session)).toEqual({ blockReason: null, systemMessage: null });
    expect(await recorded(root, "agent.commitment.gate_unchecked")).toHaveLength(3);
  });
});
