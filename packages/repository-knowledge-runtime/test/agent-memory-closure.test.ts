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
import type { AgentMemoryEntry, AnchorState } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { closeFulfilledCommitments, recordClosedPlanItem } from "../src/agent-memory-closure.js";
import {
  readAgentMemory,
  recordAgentMemory,
  type AgentMemoryEvidenceCheck,
} from "../src/agent-memory-store.js";

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const agentId = `agt_${"a".repeat(24)}`;
const verified: AgentMemoryEvidenceCheck = async () => ({ verdict: "verified" });
const now = new Date("2026-12-01T12:00:00.000Z");
const pr = (number: number) => ({ kind: "pull_request" as const, repository: "o/r", number });

async function project(): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-closure-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_memory_closure1" }));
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

function commitment(subject: string, number: number): AgentMemoryEntry {
  return {
    schemaVersion: 1,
    agentId,
    workspaceId: null,
    subject,
    kind: "commitment",
    text: `Land pull request ${number} after review.`,
    scope: { paths: [], actions: [] },
    source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
    anchors: [pr(number)],
    closesOn: [pr(number)],
    level: "agent",
    recordedAt: "2026-12-01T10:00:00.000Z",
  };
}

function state(number: number, value: "open" | "merged" | "closed"): AnchorState {
  return {
    verdict: value === "open" ? "current" : "closed",
    anchor: pr(number),
    now: {
      kind: "pull_request",
      pullRequest: { state: value, head: "a".repeat(40), commitOnBranch: null },
    },
    checkedAtMs: now.getTime(),
  };
}

describe("results Lervo observes (ADR-0693)", () => {
  it("turns a commitment into a result once its plan item is done, never for a pull request", async () => {
    const storage = await project();
    const item = (digit: string) =>
      ({ kind: "plan_item", itemId: `pli_${digit.repeat(24)}` }) as const;
    const plan = (digit: string, value: "done" | "open"): AnchorState => ({
      verdict: value === "done" ? "closed" : "current",
      anchor: item(digit),
      now: { kind: "plan_item", itemId: item(digit).itemId, state: value },
      checkedAtMs: now.getTime(),
    });
    for (const [subject, closesOn] of [
      ["a/done", item("1")],
      ["a/open", item("2")],
      ["a/merged", pr(3)],
      ["a/unknown", pr(4)],
    ] as const)
      await recordAgentMemory(storage, {
        entry: { ...commitment(subject, 9), closesOn: [closesOn] },
        checkEvidence: verified,
      });
    const closed = await closeFulfilledCommitments({
      storage,
      checkAnchors: async () => [
        plan("1", "done"),
        plan("2", "open"),
        state(3, "merged"),
        { verdict: "unverified", anchor: pr(4), reason: "timeout", checkedAtMs: 0 },
      ],
      checkEvidence: verified,
      now,
    });
    expect(closed).toBe(1);
    const entries = (await readAgentMemory(storage, agentId)).entries.map(({ entry }) => entry);
    expect(Object.fromEntries(entries.map(({ subject, kind }) => [subject, kind]))).toEqual({
      "a/done": "result",
      "a/open": "commitment",
      "a/merged": "commitment",
      "a/unknown": "commitment",
    });
    expect(entries.find(({ subject }) => subject === "a/done")).toMatchObject({
      closesOn: [],
      source: { origin: "observed", evidence: [item("1")] },
    });
  });

  it("keeps a commitment open when the result's evidence is refused", async () => {
    const storage = await project();
    const item = { kind: "plan_item", itemId: `pli_${"1".repeat(24)}` } as const;
    await recordAgentMemory(storage, {
      entry: { ...commitment("a/done", 1), closesOn: [item] },
      checkEvidence: verified,
    });
    const close = (checkEvidence: AgentMemoryEvidenceCheck) =>
      closeFulfilledCommitments({
        storage,
        checkAnchors: async () => [
          {
            verdict: "closed",
            anchor: item,
            now: { kind: "plan_item", itemId: item.itemId, state: "done" },
            checkedAtMs: now.getTime(),
          },
        ],
        checkEvidence,
        now,
      });
    expect(await close(async () => ({ verdict: "unverified", reason: "network" }))).toBe(0);
    // The same close goes through once the evidence holds.
    expect(await close(verified)).toBe(1);
  });

  it("records a plan item a turn closed as the agent's result", async () => {
    const storage = await project();
    const itemId = `pli_${"c".repeat(24)}`;
    expect(
      await recordClosedPlanItem({
        storage,
        agentId,
        workspaceId: null,
        sessionDigest: `sha256:${"d".repeat(64)}`,
        item: { itemId, title: "Ship schema 21" },
        checkEvidence: verified,
        now,
      }),
    ).toBe(true);
    expect((await readAgentMemory(storage, agentId)).entries[0]?.entry).toMatchObject({
      subject: `plan/${"c".repeat(24)}`,
      kind: "result",
      text: "Ship schema 21",
      source: { origin: "observed", evidence: [{ kind: "plan_item", itemId }] },
    });
  });
});
