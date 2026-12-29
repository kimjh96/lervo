import { mkdtemp, rm } from "node:fs/promises";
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
import { afterEach, describe, expect, it } from "vitest";

import { recordWorkMemory, workMemoryEntries } from "../src/agent-memory-from-work.js";
import { readAgentMemory, type AgentMemoryEvidenceCheck } from "../src/agent-memory-store.js";

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const agentId = `agt_${"a".repeat(24)}`;
const verified: AgentMemoryEvidenceCheck = async () => ({ verdict: "verified" });
const now = new Date("2026-12-01T12:00:00.000Z");

async function project(): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-from-work-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_memory_fromwork1" }));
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

const itemId = `pli_${"c".repeat(24)}`;
const reviewed = `pli_${"d".repeat(24)}`;
const worker = { agentId, workspaceId: `wsp_${"b".repeat(24)}` };
const commit = "e".repeat(40);

describe("agent memory from work (ADR-0701, ADR-0885)", () => {
  const reason = `R1: ${"the cache drops its oldest entry. ".repeat(30)}Fix it in apps/a.ts.`;
  const sentBack = (words: string) => ({
    kind: "sent_back" as const,
    author: worker,
    work: { itemId, reviewed, commit, reason: words },
    paths: ["apps/a.ts"],
  });

  it("keeps the whole reason a review gave as its author's lessons, on its files, once", async () => {
    const storage = await project();
    expect(await recordWorkMemory(storage, sentBack(reason), verified, now)).toBeNull();
    expect(await recordWorkMemory(storage, sentBack(reason), verified, now)).toBeNull();
    const first = (await readAgentMemory(storage, agentId)).entries;
    expect(first).toHaveLength(2);
    for (const { entry } of first)
      expect(entry).toMatchObject({
        agentId,
        kind: "feedback",
        scope: { paths: ["apps/a.ts"], actions: [] },
        source: {
          origin: "observed",
          evidence: [
            { kind: "plan_item", itemId },
            { kind: "plan_item", itemId: reviewed },
            { kind: "commit", sha: commit },
          ],
        },
        // An anchor on either record would mark the lesson stale once it closes.
        anchors: [],
      });
    expect(first.some(({ entry }) => entry.text.endsWith("Fix it in apps/a.ts."))).toBe(true);
    // The same review sends the work back again, for another reason: both stay.
    expect(await recordWorkMemory(storage, sentBack("R2: no test."), verified, now)).toBeNull();
    expect((await readAgentMemory(storage, agentId)).entries).toHaveLength(3);
  });

  it("writes no lesson whose evidence does not show, and says why", async () => {
    const storage = await project();
    const missing: AgentMemoryEvidenceCheck = async () => ({ verdict: "missing" });
    expect(await recordWorkMemory(storage, sentBack(reason), missing, now)).toBe(
      "agent_memory_evidence_missing",
    );
    expect((await readAgentMemory(storage, agentId)).entries).toEqual([]);
  });

  it("keeps a failed check as the pushing agent's lesson, on its files, with the commit", () => {
    const lesson = {
      subject: "failed-check/0123456789abcdef",
      text: 'Check "Test" failed: broke.',
    };
    const change = { kind: "check_failed", agent: worker, commit, lesson, paths: ["src/a.ts"] };
    const entries = workMemoryEntries(change as Parameters<typeof workMemoryEntries>[0], now);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      kind: "feedback",
      ...lesson,
      source: { origin: "observed", evidence: [{ kind: "commit", sha: commit }] },
    });
    expect(JSON.stringify(entries[0])).toContain("src/a.ts");
  });

  it("keeps the exact files of a change too large for its paths beside their folders (ADR-1074)", () => {
    const paths = Array.from({ length: 17 }, (_, at) => `src/s-${at}.ts`);
    for (const entry of workMemoryEntries({ ...sentBack("R1: wrong."), paths }, now))
      expect(entry.scope).toEqual({ paths: ["src/"], files: paths, actions: [] });
  });

  it("records a plan close: done as a result, cancelled or superseded as a decision", async () => {
    const closer = worker;
    const item = { itemId, title: "Batch the capture queue" };
    const done = workMemoryEntries(
      {
        kind: "plan_closed",
        closer,
        item,
        state: "done",
        reason: "Merged",
        commits: [commit],
        tags: ["v0.81.0"],
      },
      now,
    );
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({
      kind: "result",
      text: "Batch the capture queue: Merged",
      source: {
        evidence: [
          { kind: "plan_item", itemId },
          { kind: "commit", sha: commit },
          { kind: "tag", name: "v0.81.0" },
        ],
      },
    });
    const cancelled = workMemoryEntries(
      {
        kind: "plan_closed",
        closer,
        item,
        state: "cancelled",
        reason: "ADR-0701 removes the queue",
        commits: [],
        tags: [],
      },
      now,
    );
    expect(cancelled).toHaveLength(1);
    expect(cancelled[0]).toMatchObject({
      kind: "decision",
      text: 'Cancelled "Batch the capture queue": ADR-0701 removes the queue',
      source: { evidence: [{ kind: "plan_item", itemId }] },
    });
  });
});
