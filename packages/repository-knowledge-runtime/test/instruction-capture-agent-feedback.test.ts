import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import {
  applyInitPlan,
  createInitPlan,
  loadProjectManifest,
  readEffectNotices,
  recordEffectNotice,
  resolveProjectPaths,
} from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  selectAgentMemoryAtStart,
  type DurableInstructionCatalogInspection,
  type InstructionCaptureAssessment,
} from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { scanGonePaths } from "../src/agent-memory-paths-gone.js";
import { readAgentMemory } from "../src/agent-memory-store.js";
import { routeOwnerFeedbackToAgent } from "../src/instruction-capture-agent-feedback.js";
import { runGovernedCaptureCall } from "../src/instruction-capture-assessment.js";
import type { QueuedInstructionCapture } from "../src/instruction-capture-queue.js";

vi.mock("../src/instruction-capture-assessment.js", () => ({ runGovernedCaptureCall: vi.fn() }));
vi.mock("@lervo/project", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lervo/project")>();
  return { ...actual, recordEffectNotice: vi.fn(actual.recordEffectNotice) };
});
const governed = vi.mocked(runGovernedCaptureCall);
/** The independent feedback check's answer. */
const crossCheck = {
  says(verdict: "agree" | "disagree" | "deferred" | "failed") {
    governed.mockResolvedValue(
      (verdict === "deferred"
        ? { status: "deferred", reason: "knowledge_provider_paused" }
        : verdict === "failed"
          ? { status: "failed" }
          : {
              status: "assessed",
              provider: "claude",
              value: { schemaVersion: 1, verdict },
              usage: null,
            }) as never,
    );
  },
};

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(() => {
  governed.mockReset();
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
    crossCheck.says("agree");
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

  // ADR-0895: a correction on no file came back at no edit.
  it("is on the files the owner names, else those the answered turn names", async () => {
    const storage = await project();
    const root = storage.paths.repositoryRoot;
    execFileSync("git", ["init", "-q"], { cwd: root });
    for (const name of ["parser.ts", "printer.ts"]) await writeFile(resolve(root, name), "");
    execFileSync("git", ["add", "parser.ts", "printer.ts"], { cwd: root });
    const as = ["-c", "user.name=T", "-c", "user.email=t@example.invalid"];
    execFileSync("git", [...as, "commit", "-q", "-m", "files"], { cwd: root });
    crossCheck.says("agree");
    const paths = async (ownerTurn: string) => {
      const said = input(storage, "this_agent");
      const precedingAgentTurn = "I changed printer.ts.";
      said.capture = { ...said.capture, ownerTurn, precedingAgentTurn };
      expect(await routeOwnerFeedbackToAgent(said)).toEqual({ outcome: "agent_feedback" });
      return (await readAgentMemory(storage, agentId)).entries.at(-1)!.entry.scope.paths;
    };
    expect(await paths("Leave parser.ts alone.")).toEqual(["parser.ts"]);
    expect(await paths("That is a stopgap.")).toEqual(["printer.ts"]);
  });

  it("outlives the files of the answered turn, and rests with a file the owner named", async () => {
    const storage = await project();
    const root = storage.paths.repositoryRoot;
    const as = ["-c", "user.name=T", "-c", "user.email=t@example.invalid"];
    const git = (...args: string[]) => execFileSync("git", [...as, ...args], { cwd: root });
    git("init", "-q", "-b", "main");
    for (const name of ["parser.ts", "printer.ts"]) await writeFile(resolve(root, name), "");
    git("add", "parser.ts", "printer.ts");
    git("commit", "-q", "-m", "files");
    crossCheck.says("agree");
    const correct = async (subject: string, ownerTurn: string) => {
      const said = input(storage, "this_agent");
      const precedingAgentTurn = "Merged #888, which changed printer.ts.";
      said.capture = { ...said.capture, ownerTurn, precedingAgentTurn };
      said.assessment.agentFeedback!.subject = subject;
      expect(await routeOwnerFeedbackToAgent(said)).toEqual({ outcome: "agent_feedback" });
    };
    await correct("merge/ask-first", "Ask me before you merge anything.");
    await correct("parser/alone", "Leave parser.ts alone.");
    git("rm", "-q", "parser.ts", "printer.ts");
    git("commit", "-q", "-m", "drop both");
    expect(await scanGonePaths({ store: storage, root, now })).toMatchObject({
      status: "scanned",
      dormant: 1,
    });
    const entries = (await readAgentMemory(storage, agentId)).entries;
    const dormant = new Map(entries.map(({ entry }) => [entry.subject, entry.dormant ?? null]));
    expect(dormant.get("merge/ask-first")).toBeNull();
    expect(dormant.get("parser/alone")).toMatchObject({
      reason: "paths_gone",
      paths: ["parser.ts"],
    });
    const start = selectAgentMemoryAtStart({
      entries,
      states: new Map(),
      conversationId: null,
      characterLimit: 1_500,
    });
    expect(start.text).toContain("Ask the owner before merging.");
    expect(start.text).toContain("merge/ask-first");
    expect(start.text).not.toContain("parser/alone");
  });

  it("says in the notice when the repository's files could not be listed", async () => {
    const storage = await project();
    crossCheck.says("agree");
    await routeOwnerFeedbackToAgent(input(storage, "this_agent"));
    const notices = await readEffectNotices(storage.paths.repositoryRoot);
    expect(notices.at(-1)!.reason).toContain("files could not be listed, so no edit brings it");
  });

  it("stays a rule when it applies to every agent, is unsure, names no agent, or fails the check", async () => {
    const storage = await project();
    crossCheck.says("agree");
    expect(await routeOwnerFeedbackToAgent(input(storage, "all_agents"))).toBeNull();
    expect(await routeOwnerFeedbackToAgent(input(storage, "unsure"))).toBeNull();
    expect(await routeOwnerFeedbackToAgent(input(storage, "this_agent", null))).toBeNull();
    crossCheck.says("disagree");
    expect(await routeOwnerFeedbackToAgent(input(storage, "this_agent"))).toBeNull();
    crossCheck.says("deferred");
    expect(await routeOwnerFeedbackToAgent(input(storage, "this_agent"))).toEqual({
      deferred: "knowledge_provider_paused",
    });
  });

  it("routes a turn typed into an agent's own session, checking the feedback itself", async () => {
    const storage = await project();
    crossCheck.says("agree");
    const terminal = input(storage, "this_agent", null);
    terminal.capture = {
      ...terminal.capture,
      source: "terminal_prompt",
      conversation: null,
      addressedAgentId: agentId,
    };
    expect(await routeOwnerFeedbackToAgent(terminal)).toEqual({ outcome: "agent_feedback" });
    const call = governed.mock.calls[0]![0];
    expect(call.call.stage).toBe("agent_feedback_cross_check");
    expect(await call.request()).toMatchObject({
      untrustedOwnerTurn: "Ask me before you merge anything.",
      untrustedFeedback: { applies: "this_agent", subject: "merge/ask-first" },
    });
    crossCheck.says("failed");
    expect(await routeOwnerFeedbackToAgent(input(storage, "this_agent"))).toBeNull();
  });

  it("settles the correction as memory even when its notice cannot be written", async () => {
    const storage = await project();
    crossCheck.says("agree");
    vi.mocked(recordEffectNotice).mockRejectedValueOnce(new Error("journal unwritable"));
    // Settled as memory, so the resident never assesses the turn again into a rule as well.
    expect(await routeOwnerFeedbackToAgent(input(storage, "this_agent"))).toEqual({
      outcome: "agent_feedback",
    });
    expect((await readAgentMemory(storage, agentId)).entries).toHaveLength(1);
  });
});
