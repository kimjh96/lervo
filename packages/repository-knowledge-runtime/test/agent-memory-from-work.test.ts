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

import { recordWorkMemory, workMemoryEntry } from "../src/agent-memory-from-work.js";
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
const worker = { agentId, workspaceId: `wsp_${"b".repeat(24)}` };
const commit = "e".repeat(40);

describe("agent memory from work records (ADR-0701)", () => {
  it("records work sent back with a commit as the worker's result, from the record's words", async () => {
    const storage = await project();
    const change = {
      kind: "work_done" as const,
      worker,
      item: { itemId, title: "Ship schema 21", doneWhen: "Readers accept schema 21" },
      commit,
    };
    expect(await recordWorkMemory(storage, change, verified, now)).toBeNull();
    expect(await recordWorkMemory(storage, change, verified, now)).toBeNull();
    const { entries } = await readAgentMemory(storage, agentId);
    // The same work merges into one entry.
    expect(entries).toHaveLength(1);
    expect(entries[0]?.entry).toMatchObject({
      subject: `plan/${"c".repeat(24)}`,
      kind: "result",
      text: "Ship schema 21. Finished when: Readers accept schema 21",
      source: { origin: "observed", evidence: [{ kind: "commit", sha: commit }] },
      anchors: [{ kind: "plan_item", itemId }],
    });
  });

  it("refuses a result whose evidence does not show, and says why", async () => {
    const storage = await project();
    const missing: AgentMemoryEvidenceCheck = async () => ({ verdict: "missing" });
    const reason = await recordWorkMemory(
      storage,
      {
        kind: "work_done",
        worker,
        item: { itemId, title: "Ship schema 21", doneWhen: "Readers accept it" },
        commit,
      },
      missing,
      now,
    );
    expect(reason).not.toBeNull();
    expect((await readAgentMemory(storage, agentId)).entries).toEqual([]);
  });

  it("records a plan close: done as a result, cancelled or superseded as a decision", async () => {
    const closer = worker;
    const item = { itemId, title: "Batch the capture queue" };
    const done = workMemoryEntry(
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
    expect(done).toMatchObject({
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
    const cancelled = workMemoryEntry(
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
    expect(cancelled).toMatchObject({
      kind: "decision",
      text: 'Cancelled "Batch the capture queue": ADR-0701 removes the queue',
      source: { evidence: [{ kind: "plan_item", itemId }] },
    });
  });

  it("gives a problem verdict to the worker as feedback without the verdict's words", async () => {
    const storage = await project();
    const reviewer = `agt_${"f".repeat(24)}`;
    expect(
      await recordWorkMemory(
        storage,
        {
          kind: "review_problem",
          worker,
          reviewerAgentId: reviewer,
          item: { itemId, title: "Ship schema 21" },
          commit,
        },
        verified,
        now,
      ),
    ).toBeNull();
    const [stored] = (await readAgentMemory(storage, agentId)).entries;
    expect(stored?.entry).toMatchObject({
      subject: `review/${"c".repeat(24)}`,
      kind: "feedback",
      text: `${reviewer} found a problem with ${commit} of "Ship schema 21".`,
      anchors: [{ kind: "plan_item", itemId }],
    });
    // Nothing goes to the reviewer.
    expect((await readAgentMemory(storage, reviewer)).entries).toEqual([]);
  });
});
