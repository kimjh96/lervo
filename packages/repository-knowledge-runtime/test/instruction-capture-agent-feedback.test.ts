import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import {
  applyInitPlan,
  createInitPlan,
  loadProjectManifest,
  readEffectNotices,
  resolveProjectPaths,
} from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";
import type {
  DurableInstructionCatalogInspection,
  InstructionCaptureAssessment,
} from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readAgentMemory } from "../src/agent-memory-store.js";
import { routeOwnerFeedbackToAgent } from "../src/instruction-capture-agent-feedback.js";
import { crossCheckCapturedInstruction } from "../src/instruction-capture-cross-check.js";
import type { QueuedInstructionCapture } from "../src/instruction-capture-queue.js";

vi.mock("../src/instruction-capture-cross-check.js", () => ({
  crossCheckCapturedInstruction: vi.fn(),
}));
const crossCheck = vi.mocked(crossCheckCapturedInstruction);

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(() => {
  crossCheck.mockReset();
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const agentId = `agt_${"a".repeat(24)}`;
const now = new Date("2026-12-01T12:00:00.000Z");

/** A project whose writer selects 21, with its knowledge store opened the way the route opens it. */
async function project(): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-owner-feedback-"));
  const state = await mkdtemp(resolve(tmpdir(), "lervo-owner-feedback-state-"));
  roots.push(root, state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_owner_feedback1" }));
  const paths = resolveProjectPaths(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: (await loadProjectManifest(root)).projectId,
    writableEventSchemaVersion: 21,
  });
  opened.push(events);
  return {
    manifest: await loadProjectManifest(root),
    paths,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    writableEventSchemaVersion: 21,
    close: async () => {},
  };
}

function input(
  storage: ProjectStorage,
  applies: "this_agent" | "all_agents" | "unsure",
  conversationAgent: string | null = agentId,
) {
  return {
    context: {
      storage,
      provider: "claude" as const,
      signal: new AbortController().signal,
      liveWorkPending: async () => false,
      now: () => now,
    },
    capture: {
      schemaVersion: 1,
      captureId: `kcap_${"c".repeat(24)}`,
      source: "conversation",
      provider: "claude",
      ownerTurn: "Ask me before you merge anything.",
      precedingAgentTurn: "Merged #888.",
      promptDigest: `sha256:${"d".repeat(64)}`,
      conversation: { conversationEventId: "evt_conversation01", agentId: conversationAgent },
      enqueuedAt: now.toISOString(),
      expiresAt: now.toISOString(),
      attempts: 0,
    } as QueuedInstructionCapture,
    assessment: {
      schemaVersion: 1,
      captureClass: "correction_of_agent_behavior",
      durableInstruction: {} as InstructionCaptureAssessment["durableInstruction"],
      decision: null,
      reasonIds: [],
      agentFeedback: { applies, subject: "merge/ask-first", text: "Ask the owner before merging." },
    } as InstructionCaptureAssessment,
    catalog: {
      sourceSnapshotId: "ksnap_fixture",
      semanticCatalog: { canonicalInstructions: { entries: [] } },
    } as unknown as DurableInstructionCatalogInspection,
    now,
    openStore: async () => ({ ...storage, close: async () => {} }),
  };
}

describe("owner feedback about one agent's work (ADR-0693 decision 2)", () => {
  it("becomes that agent's feedback entry after the cross-check, named in the notice", async () => {
    const storage = await project();
    crossCheck.mockResolvedValue({ status: "agree", reasonIds: [], tokens: 10 });
    expect(await routeOwnerFeedbackToAgent(input(storage, "this_agent"))).toEqual({
      outcome: "agent_feedback",
    });
    const [entry] = (await readAgentMemory(storage, agentId)).entries;
    const itemId = entry!.itemId;
    expect(entry?.entry).toMatchObject({
      kind: "feedback",
      subject: "merge/ask-first",
      source: { origin: "owner_feedback", workDigest: `sha256:${"d".repeat(64)}` },
    });
    const notices = await readEffectNotices(storage.paths.repositoryRoot);
    expect(notices.at(-1)).toMatchObject({
      effect: "owner_feedback_to_agent_memory",
      targets: [agentId, itemId],
      undo: `lervo agent memory promote ${itemId}`,
    });
  });

  it("stays a rule when it applies to every agent, is unsure, names no agent, or fails the check", async () => {
    const storage = await project();
    crossCheck.mockResolvedValue({ status: "agree", reasonIds: [], tokens: 10 });
    expect(await routeOwnerFeedbackToAgent(input(storage, "all_agents"))).toBeNull();
    expect(await routeOwnerFeedbackToAgent(input(storage, "unsure"))).toBeNull();
    expect(await routeOwnerFeedbackToAgent(input(storage, "this_agent", null))).toBeNull();
    crossCheck.mockResolvedValue({ status: "disagree", reasonIds: ["added"], tokens: 10 });
    expect(await routeOwnerFeedbackToAgent(input(storage, "this_agent"))).toBeNull();
    crossCheck.mockResolvedValue({ status: "deferred", reason: "knowledge_provider_paused" });
    expect(await routeOwnerFeedbackToAgent(input(storage, "this_agent"))).toEqual({
      deferred: "knowledge_provider_paused",
    });
  });
});
