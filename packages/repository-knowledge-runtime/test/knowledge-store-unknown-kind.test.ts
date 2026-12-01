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
import {
  knowledgeManifestDigest,
  knowledgeRuleSetDigest,
  sha256,
  type KnowledgeItem,
} from "@lervo/repository-knowledge";
import { afterEach, expect, it } from "vitest";

import { readKnowledgeStore, writeKnowledge } from "../src/knowledge-store.js";
import { listKnowledgeRules, readDeliverableKnowledgeRules } from "../src/knowledge-store-reads.js";

// ADR-0693: from schema 21 a reader admits any item kind of the schema's pattern, so an item a
// later release writes folds here without harm, and this release writes only the kinds it knows.

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const ruleId = `rule_${"a".repeat(24)}`;
// An item of a kind no release knows yet, as a later release would write it.
const laterItem: KnowledgeItem = {
  itemId: `playbook_${"b".repeat(24)}`,
  kind: "team_playbook",
  contentHash: sha256("a later release's item"),
};
const ruleText = new TextEncoder().encode("# Rule\n\nRespond to the owner in Korean.\n");
const rule: KnowledgeItem = { itemId: ruleId, kind: "owner_rule", contentHash: sha256(ruleText) };

async function events(root: string) {
  const store = await SQLiteEventStore.open({
    path: resolveProjectPaths(root).eventDatabase,
    projectId: (await loadProjectManifest(root)).projectId,
    writableEventSchemaVersion: 21,
  });
  opened.push(store);
  return store;
}

async function project(): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-knowledge-kind-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_knowledge_kind1" }));
  const paths = resolveProjectPaths(root);
  return {
    manifest: await loadProjectManifest(root),
    paths,
    events: await events(root),
    artifacts: await FileSystemCas.open(paths.cas),
    writableEventSchemaVersion: 21,
    close: async () => {},
  };
}

/** Appends an event at schema 21 exactly as a later release's writer would. */
function later(storage: ProjectStorage, type: string, payload: Record<string, unknown>) {
  const id = sha256(JSON.stringify([type, payload])).slice(7, 39);
  storage.events.append({
    eventId: `evt_${id}`,
    projectId: storage.manifest.projectId,
    runId: `run_${id}`,
    sessionId: `ses_${id}`,
    type: type as never,
    schemaVersion: 21,
    occurredAt: String(payload.occurredAt),
    actor: { kind: "system" },
    policyVersion: sha256("lervo.knowledge-store.v1"),
    payload,
  });
}

async function storeWithLaterKind(): Promise<ProjectStorage> {
  const storage = await project();
  await storage.artifacts.put(ruleText);
  later(storage, "knowledge.migration.recorded", {
    projectId: storage.manifest.projectId,
    repositoryId: storage.manifest.projectId,
    planId: `kmp_${"2".repeat(24)}`,
    phase: "applied",
    itemCount: 0,
    planDigest: sha256("plan"),
    storeVersion: 0,
    occurredAt: "2026-12-01T01:00:00.000Z",
  });
  later(storage, "knowledge.version.published", {
    projectId: storage.manifest.projectId,
    version: 1,
    manifestDigest: knowledgeManifestDigest([rule, laterItem]),
    baseVersion: 0,
    requestId: `kwr_${"1".repeat(24)}`,
    writer: "local",
    ruleSetDigest: knowledgeRuleSetDigest([rule]),
    itemChanges: [
      { ...rule, change: "added" },
      { ...laterItem, change: "added" },
    ],
    occurredAt: "2026-12-01T01:00:01.000Z",
  });
  return storage;
}

it("folds an item of an unknown kind without changing the rules, their digest, or delivery", async () => {
  const storage = await storeWithLaterKind();
  const root = storage.paths.repositoryRoot;
  const ledger = readKnowledgeStore(storage);
  expect(ledger.version).toBe(1);
  expect(ledger.items.get(laterItem.itemId)).toEqual(laterItem);
  // The manifest keeps the item, so this release's next write states the store truly.
  expect(ledger.manifestDigest).toBe(knowledgeManifestDigest([rule, laterItem]));
  expect(ledger.ruleSetDigest).toBe(knowledgeRuleSetDigest([rule]));
  const deliverable = await readDeliverableKnowledgeRules(storage, root);
  expect(deliverable.rules.map((entry) => entry.ruleId)).toEqual([ruleId]);
  const listing = await listKnowledgeRules(storage, root);
  expect(listing.rules.map((entry) => entry.ruleId)).toEqual([ruleId]);

  // A reopened store reads the same.
  const reopened = { ...storage, events: await events(root) };
  expect(readKnowledgeStore(reopened).manifestDigest).toBe(ledger.manifestDigest);
});

it("keeps a later release's item through this release's writes, and never writes its kind", async () => {
  const storage = await storeWithLaterKind();
  const nextText = new TextEncoder().encode("# Rule\n\nAnswer the owner in Korean.\n");
  const next = { ...rule, contentHash: sha256(nextText) };
  const published = await writeKnowledge(storage, {
    request: {
      requestId: `kwr_${"3".repeat(24)}`,
      origin: "owner",
      baseVersion: 1,
      afterRequestIds: [],
      changes: [{ itemId: ruleId, kind: "owner_rule", contentHash: next.contentHash }],
    },
    contents: new Map([[next.contentHash, nextText]]),
    writer: "local",
  });
  expect(published).toMatchObject({
    outcome: "publish",
    version: 2,
    manifestDigest: knowledgeManifestDigest([next, laterItem]),
  });
  expect(readKnowledgeStore(storage).items.get(laterItem.itemId)).toEqual(laterItem);

  const bytes = new TextEncoder().encode("a later release's item, changed");
  const refused = await writeKnowledge(storage, {
    request: {
      requestId: `kwr_${"4".repeat(24)}`,
      origin: "lervo",
      baseVersion: 2,
      afterRequestIds: [],
      changes: [
        { itemId: laterItem.itemId, kind: "team_playbook" as never, contentHash: sha256(bytes) },
      ],
    },
    contents: new Map([[sha256(bytes), bytes]]),
    writer: "local",
  });
  expect(refused).toMatchObject({ outcome: "rejected", failureCode: "request_invalid" });
  expect(readKnowledgeStore(storage).version).toBe(2);
});
