import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import {
  applyInitPlan,
  createInitPlan,
  loadProjectManifest,
  resolveProjectPaths,
} from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";
import type { AgentMemoryEntry } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

import { agentMemoryCanonUnchecked } from "../src/agent-memory-canon-state.js";
import { checkAgentMemoryAgainstCanon } from "../src/agent-memory-canon.js";
import { AgentMemoryError, readAgentMemory, recordAgentMemory } from "../src/agent-memory-store.js";
import { runGovernedCaptureCall } from "../src/instruction-capture-assessment.js";
import { readDeliverableKnowledgeRules } from "../src/knowledge-store-reads.js";

// ADR-0693 "Against canon": a verdict whose hold could not be written settles nothing.
vi.mock("../src/instruction-capture-assessment.js", async (original) => ({
  ...(await original<typeof import("../src/instruction-capture-assessment.js")>()),
  runGovernedCaptureCall: vi.fn(),
}));
/** Which write of a check the store refuses: the one that sets a hold, or the one that ends it. */
const refusing = vi.hoisted(() => ({ write: "hold" as "hold" | "release" }));
vi.mock("../src/agent-memory-store.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/agent-memory-store.js")>();
  return {
    ...actual,
    recordAgentMemory: vi.fn(async (...args: Parameters<typeof actual.recordAgentMemory>) => {
      const { heldAgainstCanon } = args[1].entry;
      if (
        refusing.write === "hold" ? (heldAgainstCanon ?? null) !== null : heldAgainstCanon === null
      )
        throw new actual.AgentMemoryError("agent_memory_invalid", "refused for the test");
      return actual.recordAgentMemory(...args);
    }),
  };
});

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const ruleId = `rule_${"1".repeat(24)}`;

async function project(): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-canon-refused-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_memory_canon02" }));
  await mkdir(resolve(root, "docs/instructions/generated"), { recursive: true });
  await writeFile(
    resolve(root, `docs/instructions/generated/${ruleId}.md`),
    "# Squash-merge pull requests\n\nAlways squash-merge.\n",
  );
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

const decision: AgentMemoryEntry = {
  schemaVersion: 1,
  agentId: `agt_${"a".repeat(24)}`,
  workspaceId: null,
  subject: "merge/style",
  kind: "decision",
  text: "Merge pull requests with a merge commit.",
  scope: { paths: [], actions: ["merge"] },
  source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
  anchors: [],
  closesOn: [],
  level: "agent",
  recordedAt: "2026-12-01T10:00:00.000Z",
};

describe("a hold the store refuses (ADR-0693)", () => {
  it("records the check as failed instead of settling it", async () => {
    const storage = await project();
    await recordAgentMemory(storage, {
      entry: decision,
      checkEvidence: async () => ({ verdict: "verified" }),
    });
    vi.mocked(runGovernedCaptureCall).mockResolvedValue({
      status: "assessed",
      provider: "claude",
      value: { schemaVersion: 1, verdict: "contradicts", ruleIds: [ruleId] },
      usage: null,
    } as never);
    expect(
      await checkAgentMemoryAgainstCanon(
        {
          storage,
          provider: "claude",
          signal: new AbortController().signal,
          liveWorkPending: async () => false,
          now: () => new Date("2026-12-01T12:00:00.000Z"),
        },
        storage,
        async () => undefined,
      ),
    ).toMatchObject({ checked: 0, held: 0, failed: 1 });
    const entries = (await readAgentMemory(storage, null)).entries;
    const rules = await readDeliverableKnowledgeRules(storage, storage.paths.repositoryRoot);
    expect([
      ...(
        await agentMemoryCanonUnchecked(storage.paths.repositoryRoot, entries, rules.ruleSetDigest)
      ).values(),
    ]).toEqual(["check_failed"]);
    expect(entries[0]?.entry.heldAgainstCanon ?? null).toBeNull();
    // The check did try to write the hold, and the store refused that one write.
    const write = vi.mocked(recordAgentMemory).mock;
    const holds = write.calls.flatMap(([, input], index) =>
      (input.entry.heldAgainstCanon ?? null) === null ? [] : [index],
    );
    expect(holds).toHaveLength(1);
    await expect(write.results[holds[0]!]!.value).rejects.toBeInstanceOf(AgentMemoryError);
  });

  it("keeps an entry unsettled while its release is refused", async () => {
    refusing.write = "release";
    const storage = await project();
    const root = storage.paths.repositoryRoot;
    await recordAgentMemory(storage, {
      entry: decision,
      checkEvidence: async () => ({ verdict: "verified" }),
    });
    const check = (verdict: string, ruleIds: string[]) => {
      vi.mocked(runGovernedCaptureCall).mockResolvedValue({
        status: "assessed",
        provider: "claude",
        value: { schemaVersion: 1, verdict, ruleIds },
        usage: null,
      } as never);
      const context = {
        storage,
        provider: "claude" as const,
        signal: new AbortController().signal,
        liveWorkPending: async () => false,
        now: () => new Date("2026-12-01T12:00:00.000Z"),
      };
      return checkAgentMemoryAgainstCanon(context, storage, async () => undefined);
    };
    expect(await check("contradicts", [ruleId])).toMatchObject({ held: 1, failed: 0 });
    await writeFile(
      resolve(root, `docs/instructions/generated/${ruleId}.md`),
      "# Merge pull requests\n\nAny merge method will do.\n",
    );
    expect(await check("consistent", [])).toMatchObject({ released: 0, failed: 1 });
    const entries = (await readAgentMemory(storage, null)).entries;
    expect(entries[0]?.entry.heldAgainstCanon?.ruleIds).toEqual([ruleId]);
    const { ruleSetDigest } = await readDeliverableKnowledgeRules(storage, root);
    // It agreed with every rule in force, yet it is still held: that is no finished check.
    expect([...(await agentMemoryCanonUnchecked(root, entries, ruleSetDigest)).values()]).toEqual([
      "check_failed",
    ]);
  });
});
