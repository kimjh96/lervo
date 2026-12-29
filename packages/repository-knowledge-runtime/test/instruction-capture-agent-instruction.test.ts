import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { listAgents, registerAgent } from "@lervo/agent-workforce";
import { applyInitPlan, createInitPlan, readEffectNotices } from "@lervo/project";
import {
  derivedMap,
  MESSAGE_SHAPE,
  RECORD_SHAPE,
  EMPTY_WORK_LEDGER,
  type DurableInstructionCatalogInspection,
  type InstructionCaptureAssessment,
  type WorkRecord,
} from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { routeOwnerInstructionToAgent } from "../src/instruction-capture-agent-instruction.js";
import { groupOwnerRecordExchanges } from "../src/instruction-capture-exchange.js";
import { runGovernedCaptureCall } from "../src/instruction-capture-assessment.js";
import type { QueuedInstructionCapture } from "../src/instruction-capture-queue.js";

vi.mock("../src/instruction-capture-assessment.js", () => ({ runGovernedCaptureCall: vi.fn() }));
const governed = vi.mocked(runGovernedCaptureCall);
const check = (verdict: "agree" | "disagree") =>
  governed.mockResolvedValue({
    status: "assessed",
    provider: "claude",
    value: { schemaVersion: 1, verdict },
    usage: null,
  } as never);

const roots: string[] = [];
// A block body: a returned mock would run again as the test's teardown.
beforeEach(() => {
  governed.mockReset();
});
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const now = new Date("2026-12-04T03:00:00.000Z");
const OWNER_TURN = "@Noel 너는 항상 해요체로 짧게 말해. 고마워.";
const catalog = {
  complete: true,
  sourceSnapshotId: "snap",
  semanticCatalog: {
    schemaVersion: 1,
    retrievalLanguage: "en",
    canonicalInstructions: { complete: true, entries: [] },
  },
} as DurableInstructionCatalogInspection;

async function setup() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-owner-instruction-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_owner_instruction1" }));
  // The agent the owner's @Noel names; only a team agent's @name is left out of a quote.
  const agent = await registerAgent({
    repositoryRoot: root,
    roleId: "developer",
    displayName: "Noel",
  });
  const capture = {
    schemaVersion: 1,
    captureId: `kcap_${"1".repeat(24)}`,
    source: "terminal_prompt",
    provider: "claude",
    ownerTurn: OWNER_TURN,
    precedingAgentTurn: "Done.",
    promptDigest: `sha256:${"2".repeat(64)}`,
    conversation: null,
    addressedAgentId: agent.agentId,
    messageId: `msg_${"3".repeat(24)}`,
    saidAt: now.toISOString(),
    enqueuedAt: now.toISOString(),
    expiresAt: "2026-12-05T03:00:00.000Z",
    attempts: 0,
  } as QueuedInstructionCapture;
  const assessment = (ownerWords: string[]): InstructionCaptureAssessment =>
    ({
      schemaVersion: 1,
      captureClass: "durable_instruction",
      durableInstruction: {} as never,
      decision: null,
      reasonIds: [],
      agentInstruction: { kind: "habit", ownerWords },
    }) as InstructionCaptureAssessment;
  const route = (words: string[], target: QueuedInstructionCapture = capture) =>
    routeOwnerInstructionToAgent({
      context: { storage: { paths: { repositoryRoot: root } } } as never,
      capture: target,
      assessment: assessment(words),
      catalog,
      now,
    });
  const instructions = async () =>
    (await listAgents(root, { readOnly: true })).find((a) => a.agentId === agent.agentId)
      ?.instructions ?? [];
  return { root, agent, capture, route, instructions };
}

describe("an owner's instruction for one agent (pli_e80445c3)", () => {
  it("keeps it on that agent in the owner's words, with its source, instead of a rule", async () => {
    const f = await setup();
    check("agree");
    expect(await f.route(["너는 항상 해요체로 짧게 말해."])).toEqual({
      outcome: "agent_instruction",
    });
    expect(await f.instructions()).toEqual([
      expect.objectContaining({
        kind: "habit",
        text: "너는 항상 해요체로 짧게 말해.",
        source: { via: "app", messageIds: [`msg_${"3".repeat(24)}`], saidAt: now.toISOString() },
      }),
    ]);
    expect((await readEffectNotices(f.root)).map((notice) => notice.effect)).toContain(
      "owner_instruction_to_agent",
    );
  });

  it("stays a rule when a quote is not the owner's, the check disagrees, or no agent was addressed", async () => {
    const f = await setup();
    check("agree");
    expect(await f.route(["너는 항상 합니다체로 말해."])).toBeNull();
    const { addressedAgentId: _addressed, ...unaddressed } = f.capture;
    expect(await f.route(["너는 항상 해요체로 짧게 말해."], unaddressed)).toBeNull();
    expect(governed).not.toHaveBeenCalled();
    check("disagree");
    expect(await f.route(["너는 항상 해요체로 짧게 말해."])).toBeNull();
    expect(await f.instructions()).toEqual([]);
  });
});

describe("which agent an instruction is for (Bora on #1065)", () => {
  it("names the agent the message reached to the check, which judges whose words they are", async () => {
    const f = await setup();
    check("agree");
    await f.route(["너는 항상 해요체로 짧게 말해."]);
    const call = governed.mock.calls[0]![0] as { request: () => Promise<unknown> };
    expect(await call.request()).toMatchObject({
      addressedAgent: {
        agentId: f.agent.agentId,
        displayName: f.agent.displayName,
        roleId: "developer",
      },
    });
  });

  it("never takes a sentence from a message that reached another agent", async () => {
    const f = await setup();
    check("agree");
    const other = await registerAgent({ repositoryRoot: f.root, roleId: "developer" });
    const record = `pli_${"7".repeat(24)}`;
    const earlier = {
      ...f.capture,
      captureId: `kcap_${"8".repeat(24)}`,
      ownerTurn: "Juno는 앞으로 차분하게 말해요.",
      addressedAgentId: other.agentId,
      messageId: `msg_${"9".repeat(24)}`,
      saidAt: "2026-12-04T02:59:00.000Z",
    } as QueuedInstructionCapture;
    const ledger = {
      ...EMPTY_WORK_LEDGER,
      records: derivedMap(
        new Map([[record, { itemId: record, state: "done" } as unknown as WorkRecord]]),
        RECORD_SHAPE,
      ),
      messages: derivedMap(
        new Map([
          [`pli_${"9".repeat(24)}`, { itemId: record, revision: 1 }],
          [`pli_${"3".repeat(24)}`, { itemId: record, revision: 1 }],
        ]),
        MESSAGE_SHAPE,
      ),
    };
    const [last] = groupOwnerRecordExchanges(ledger, [earlier, f.capture], now).queue;
    expect(last?.captureId).toBe(f.capture.captureId);
    expect(await f.route(["Juno는 앞으로 차분하게 말해요."], last!)).toBeNull();
    expect(await f.instructions()).toEqual([]);
  });
});

describe("what the check reads of the record, and which @words are said (Bora's notes)", () => {
  /** One closed record whose app messages are `captures`, oldest first; the last is assessed. */
  function closedRecord(captures: readonly QueuedInstructionCapture[]) {
    const record = `pli_${"7".repeat(24)}`;
    const ledger = {
      ...EMPTY_WORK_LEDGER,
      records: derivedMap(
        new Map([[record, { itemId: record, state: "done" } as unknown as WorkRecord]]),
        RECORD_SHAPE,
      ),
      messages: derivedMap(
        new Map(
          captures.map((capture) => [
            `pli_${capture.messageId!.slice("msg_".length)}`,
            { itemId: record, revision: 1 },
          ]),
        ),
        MESSAGE_SHAPE,
      ),
    };
    const [last] = groupOwnerRecordExchanges(ledger, captures, now).queue;
    return last!;
  }

  it("lets the check see a later message to another agent that takes the words back (#1065)", async () => {
    const f = await setup();
    const other = await registerAgent({ repositoryRoot: f.root, roleId: "developer" });
    const message = (n: string, ownerTurn: string, agentId: string, saidAt: string) =>
      ({
        ...f.capture,
        captureId: `kcap_${n.repeat(24)}`,
        ownerTurn,
        addressedAgentId: agentId,
        messageId: `msg_${n.repeat(24)}`,
        saidAt,
      }) as QueuedInstructionCapture;
    const toA = message("4", "Bora는 짧게 말해요.", f.agent.agentId, "2026-12-04T02:57:00.000Z");
    const cancel = message(
      "5",
      "아까 Bora 말투 지시는 취소해요.",
      other.agentId,
      "2026-12-04T02:58:00.000Z",
    );
    // The check disagrees once it sees the words taken back, as an independent check would.
    governed.mockImplementation((async (input: { request: () => Promise<unknown> }) => {
      const request = (await input.request()) as { untrustedOwnerTurn: string };
      const verdict = request.untrustedOwnerTurn.includes("취소") ? "disagree" : "agree";
      return { status: "assessed", provider: "claude", value: { schemaVersion: 1, verdict } };
    }) as never);
    // A to A, then the take-back to B: the record closes on B, which keeps nothing of A's.
    expect(await f.route(["Bora는 짧게 말해요."], closedRecord([toA, cancel]))).toBeNull();
    // The owner then writes A again: the check reads the whole record, the take-back to B too.
    const again = message("6", "고마워요.", f.agent.agentId, "2026-12-04T02:59:00.000Z");
    expect(await f.route(["Bora는 짧게 말해요."], closedRecord([toA, cancel, again]))).toBeNull();
    const call = governed.mock.calls.at(-1)![0] as { request: () => Promise<unknown> };
    expect(((await call.request()) as { untrustedOwnerTurn: string }).untrustedOwnerTurn).toBe(
      "Bora는 짧게 말해요.\n\n아까 Bora 말투 지시는 취소해요.\n\n고마워요.",
    );
    expect(await f.instructions()).toEqual([]);
  });

  it("does not take a sentence cut after an @word that names no team agent (#1096)", async () => {
    const f = await setup();
    check("agree");
    const types = { ...f.capture, ownerTurn: "@types 패키지는 쓰지 마세요." };
    expect(await f.route(["패키지는 쓰지 마세요."], types)).toBeNull();
    expect(governed).not.toHaveBeenCalled();
    // A team agent's @name only says whom the message is for.
    const named = { ...f.capture, ownerTurn: `@${f.agent.displayName} 패키지는 쓰지 마세요.` };
    expect(await f.route(["패키지는 쓰지 마세요."], named)).toEqual({
      outcome: "agent_instruction",
    });
  });
});
