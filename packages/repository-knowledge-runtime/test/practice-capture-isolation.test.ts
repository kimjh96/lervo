import { rm } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { listDurableInstructionCandidates } from "@lervo/repository-knowledge";
import { fixture } from "./fixture.js";
import {
  enqueueInstructionCapture,
  listQueuedInstructionCaptures,
} from "../src/instruction-capture-queue.js";
import { runInstructionCaptureCycle } from "../src/instruction-capture-stage.js";
import { practice, now } from "./practice-fixture.js";

const calls = vi.hoisted(() => ({ assess: vi.fn(), complete: vi.fn(), crossCheck: vi.fn() }));
vi.mock("../src/instruction-capture-assessment.js", () => ({
  assessInstructionCapture: calls.assess,
  // The ADR-0561 cross-check of the captured rule is a separate governed call.
  runGovernedCaptureCall: calls.crossCheck,
}));
vi.mock("../src/practice-capture.js", () => ({
  preparePracticeCapture: async () => ({ data: { outcome: "passed" } }),
  completePracticeCapture: calls.complete,
}));
const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true });
  }
});

describe("single capture call with isolated practice failure", () => {
  it("captures the original repository rule even when practice persistence fails", async () => {
    const f = await fixture(true);
    fixtures.push(f);
    await enqueueInstructionCapture({
      repositoryRoot: f.root,
      source: "terminal_prompt",
      provider: "claude",
      ownerTurn: "앞으로 사용자가 쓴 내용은 보존해.",
      messageId: `msg_${"e".repeat(24)}`,
      precedingAgentTurn: "Implemented it.",
      now,
    });
    // An admitted call reads its inputs, as the governed call does once admission grants it.
    calls.assess.mockImplementation(async (input: { prepare(): Promise<unknown> }) => ({
      prepared: await input.prepare(),
      status: "assessed",
      provider: "claude",
      usage: null,
      value: {
        schemaVersion: 1,
        captureClass: "durable_instruction",
        decision: null,
        reasonIds: [],
        practice,
        durableInstruction: {
          disposition: "canonical",
          speechAct: "directive",
          authority: "explicit_user",
          durability: "repository",
          operation: "add",
          scope: { kind: "repository", paths: [] },
          title: "Preserve user-authored content.",
          statement: "Preserve every user-owned region when updating repository documents.",
          exceptions: [],
          risk: "low",
          conflict: "none",
          confidence: "high",
          reasonIds: [],
        },
      },
    }));
    calls.crossCheck.mockImplementation(async (input: { request(): Promise<unknown> }) => {
      await input.request();
      return {
        status: "assessed",
        provider: "claude",
        usage: null,
        value: { schemaVersion: 1, verdict: "agree", reasonIds: [], statesNoRule: false },
      };
    });
    calls.complete.mockRejectedValue(new Error("Practice evidence storage failed."));
    const result = await runInstructionCaptureCycle({
      storage: f.storage,
      provider: "claude",
      signal: new AbortController().signal,
      liveWorkPending: async () => false,
      now: () => now,
    });
    expect(calls.assess).toHaveBeenCalledOnce();
    expect(calls.crossCheck).toHaveBeenCalledOnce();
    const [assessed] = calls.assess.mock.results;
    expect((await assessed!.value).prepared.request.precedingWork).toEqual({ outcome: "passed" });
    expect(result).toMatchObject({
      status: "completed",
      instructionCandidateCount: 1,
      assessedCount: 1,
    });
    expect(await listDurableInstructionCandidates(f.root)).toHaveLength(1);
    expect(await listQueuedInstructionCaptures(f.root)).toHaveLength(0);
  });
});
