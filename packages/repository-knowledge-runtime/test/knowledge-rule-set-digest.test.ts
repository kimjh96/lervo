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
import { knowledgeRuleSetDigest, sha256 } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { writeKnowledge } from "../src/knowledge-store.js";
import {
  readDeliverableKnowledgeRules,
  readKnowledgeRuleSetDigest,
} from "../src/knowledge-store-reads.js";

// pli_34cf6939: memory's check against canon compares the rule set's digest alone, so every tool
// hook read each rule body for a digest the store's ledger already keeps.

const roots: string[] = [];
const opened: ProjectStorage[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((storage) => storage.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const ruleId = `rule_${"d".repeat(24)}`;

async function project(): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-rule-set-digest-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_rule_set_digest1" }));
  const paths = resolveProjectPaths(root);
  const manifest = await loadProjectManifest(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: manifest.projectId,
    writableEventSchemaVersion: 20,
  });
  const storage: ProjectStorage = {
    manifest,
    paths,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    writableEventSchemaVersion: 20,
    close: async () => events.close(),
  };
  opened.push(storage);
  return storage;
}

/** Records the project's move to `store` authority, as `lervo upgrade` apply does. */
function migrateToStore(storage: ProjectStorage): void {
  storage.events.append({
    eventId: "evt_ruledigestmigrated",
    projectId: storage.manifest.projectId,
    runId: "run_ruledigestmigrate",
    sessionId: "ses_ruledigestmigrate",
    type: "knowledge.migration.recorded",
    schemaVersion: 20,
    occurredAt: "2026-12-01T07:00:00.000Z",
    actor: { kind: "system" },
    policyVersion: sha256("lervo.knowledge-store.v1"),
    payload: {
      projectId: storage.manifest.projectId,
      repositoryId: storage.manifest.projectId,
      planId: `kmp_${"4".repeat(24)}`,
      phase: "applied",
      itemCount: 0,
      planDigest: sha256("plan"),
      storeVersion: 0,
      occurredAt: "2026-12-01T07:00:00.000Z",
    },
  });
}

/** The storage, counting each content read and failing it, so a read that needs none still works. */
function withoutContent(storage: ProjectStorage): { storage: ProjectStorage; reads: () => number } {
  let reads = 0;
  const artifacts = Object.create(storage.artifacts) as ProjectStorage["artifacts"];
  artifacts.get = async () => {
    reads += 1;
    throw new Error("content read");
  };
  return { storage: { ...storage, artifacts }, reads: () => reads };
}

describe("the owner rules' digest without their text (pli_34cf6939)", () => {
  it("reads the store's digest from its ledger, with no rule body, when the store holds the rules", async () => {
    const storage = await project();
    const bytes = new TextEncoder().encode("# Rule\n\nRespond to the owner in Korean.\n");
    const contentHash = sha256(bytes);
    await writeKnowledge(storage, {
      request: {
        requestId: `kwr_${"d".repeat(24)}`,
        origin: "owner",
        baseVersion: 0,
        afterRequestIds: [],
        changes: [{ itemId: ruleId, kind: "owner_rule", contentHash }],
      },
      contents: new Map([[contentHash, bytes]]),
      writer: "local",
    });
    migrateToStore(storage);
    const root = storage.paths.repositoryRoot;
    const expected = knowledgeRuleSetDigest([{ itemId: ruleId, kind: "owner_rule", contentHash }]);

    const full = await readDeliverableKnowledgeRules(storage, root);
    expect(full).toMatchObject({ authority: "store", ruleSetDigest: expected, unreadable: [] });
    const counted = withoutContent(storage);
    expect(await readKnowledgeRuleSetDigest(counted.storage, root)).toBe(expected);
    expect(counted.reads()).toBe(0);
  });

  it("digests the repository's rule files as delivery does while the repository holds them", async () => {
    const storage = await project();
    const root = storage.paths.repositoryRoot;
    await mkdir(resolve(root, "docs/instructions/generated"), { recursive: true });
    const file = resolve(root, `docs/instructions/generated/${ruleId}.md`);
    await writeFile(file, "# Squash-merge pull requests\n\nAlways squash-merge.\n");

    const first = await readKnowledgeRuleSetDigest(storage, root);
    expect(first).toBe((await readDeliverableKnowledgeRules(storage, root)).ruleSetDigest);
    await writeFile(file, "# Merge pull requests\n\nAlways use a merge commit.\n");
    const second = await readKnowledgeRuleSetDigest(storage, root);
    expect(second).not.toBe(first);
    expect(second).toBe((await readDeliverableKnowledgeRules(storage, root)).ruleSetDigest);
  });
});
