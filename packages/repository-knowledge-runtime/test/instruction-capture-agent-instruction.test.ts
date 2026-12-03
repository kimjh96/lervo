import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { listAgents, registerAgent } from "@lervo/agent-workforce";
import { applyInitPlan, createInitPlan, readEffectNotices } from "@lervo/project";
import type {
  DurableInstructionCatalogInspection,
  InstructionCaptureAssessment,
} from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { routeOwnerInstructionToAgent } from "../src/instruction-capture-agent-instruction.js";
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
beforeEach(() => governed.mockReset());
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
  const agent = await registerAgent({ repositoryRoot: root, roleId: "developer" });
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
  const route = (words: string[], overrides: Partial<QueuedInstructionCapture> = {}) =>
    routeOwnerInstructionToAgent({
      context: { storage: { paths: { repositoryRoot: root } } } as never,
      capture: { ...capture, ...overrides },
      assessment: assessment(words),
      catalog,
      now,
    });
  const instructions = async () =>
    (await listAgents(root, { readOnly: true })).find((a) => a.agentId === agent.agentId)
      ?.instructions ?? [];
  return { root, agent, route, instructions };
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
    expect(
      await f.route(["너는 항상 해요체로 짧게 말해."], { addressedAgentId: undefined }),
    ).toBeNull();
    expect(governed).not.toHaveBeenCalled();
    check("disagree");
    expect(await f.route(["너는 항상 해요체로 짧게 말해."])).toBeNull();
    expect(await f.instructions()).toEqual([]);
  });
});
