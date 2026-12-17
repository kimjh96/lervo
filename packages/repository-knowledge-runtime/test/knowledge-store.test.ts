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
import type { KnowledgeStoreStorage, ProjectStorage } from "@lervo/project-storage";
import {
  knowledgeManifestDigest,
  sha256,
  type KnowledgeWriteRequest,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import {
  KnowledgeStoreError,
  readKnowledgeContent,
  readKnowledgeStore,
  writeKnowledge,
} from "../src/knowledge-store.js";
import { acknowledgeKnowledge } from "../src/knowledge-acknowledgement.js";
import { knowledgeOwnerWriteRoute } from "../src/knowledge-write-route.js";

const roots: string[] = [];
const opened: ProjectStorage[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((storage) => storage.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function project(writableEventSchemaVersion: 18 | 19 | 20 = 20): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-knowledge-store-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_knowledge_store1" }));
  const paths = resolveProjectPaths(root);
  const manifest = await loadProjectManifest(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: manifest.projectId,
    writableEventSchemaVersion,
  });
  const artifacts = await FileSystemCas.open(paths.cas);
  const storage: ProjectStorage = {
    manifest,
    paths,
    events,
    artifacts,
    writableEventSchemaVersion,
    close: async () => events.close(),
  };
  opened.push(storage);
  return storage;
}

const ruleId = `rule_${"a".repeat(24)}`;
const sessionDigest = `sha256:${"7".repeat(64)}`;
const agentId = `agt_${"c".repeat(24)}`;
const requestId = (letter: string) => `kwr_${letter.repeat(24)}`;

const checkoutRuleSetDigest = `sha256:${"5".repeat(64)}`;

/** Records the project's move to `store` authority, as `lervo upgrade` apply does. */
function migrateToStore(storage: ProjectStorage): void {
  storage.events.append({
    eventId: "evt_knowledgemigrated02",
    projectId: storage.manifest.projectId,
    runId: "run_knowledgemigrate2",
    sessionId: "ses_knowledgemigrate2",
    type: "knowledge.migration.recorded",
    schemaVersion: 20,
    occurredAt: "2026-12-01T07:00:00.000Z",
    actor: { kind: "system" },
    policyVersion: sha256("lervo.knowledge-store.v1"),
    payload: {
      projectId: storage.manifest.projectId,
      repositoryId: storage.manifest.projectId,
      planId: `kmp_${"3".repeat(24)}`,
      phase: "applied",
      itemCount: 0,
      planDigest: sha256("plan"),
      storeVersion: 0,
      occurredAt: "2026-12-01T07:00:00.000Z",
    },
  });
}

function rule(text: string) {
  const bytes = new TextEncoder().encode(`# Rule\n\n${text}\n`);
  return { bytes, contentHash: sha256(bytes) };
}

function ownerWrite(
  id: string,
  baseVersion: number,
  contentHash: string | null,
  afterRequestIds: string[] = [],
): KnowledgeWriteRequest {
  return {
    requestId: id,
    origin: "owner",
    baseVersion,
    afterRequestIds,
    changes: [{ itemId: ruleId, kind: "owner_rule", contentHash }],
  };
}

describe("knowledge store over project storage (ADR-0687)", () => {
  it("publishes a version, keeps its content in CAS, and replays a request as the same version", async () => {
    const storage = await project();
    const korean = rule("Respond to the owner in Korean.");
    const input = {
      request: ownerWrite(requestId("a"), 0, korean.contentHash),
      contents: new Map([[korean.contentHash, korean.bytes]]),
      writer: "local" as const,
    };
    expect(await writeKnowledge(storage, input)).toMatchObject({ outcome: "publish", version: 1 });
    expect(await writeKnowledge(storage, input)).toEqual({
      outcome: "already_applied",
      version: 1,
    });
    const ledger = readKnowledgeStore(storage);
    expect(ledger.version).toBe(1);
    expect(ledger.items.get(ruleId)?.contentHash).toBe(korean.contentHash);
    expect(new TextDecoder().decode(await readKnowledgeContent(storage, korean.contentHash))).toBe(
      "# Rule\n\nRespond to the owner in Korean.\n",
    );
  });

  it("publishes the later owner statement and records the conflict as resolved", async () => {
    const storage = await project();
    const first = rule("first");
    const second = rule("second");
    const third = rule("third");
    const contents = new Map([
      [first.contentHash, first.bytes],
      [second.contentHash, second.bytes],
      [third.contentHash, third.bytes],
    ]);
    await writeKnowledge(storage, {
      request: ownerWrite(requestId("a"), 0, first.contentHash),
      contents,
      writer: "hub",
    });
    await writeKnowledge(storage, {
      request: ownerWrite(requestId("b"), 1, second.contentHash),
      contents,
      writer: "hub",
    });
    expect(
      await writeKnowledge(storage, {
        request: ownerWrite(requestId("c"), 1, third.contentHash),
        contents,
        writer: "hub",
      }),
    ).toMatchObject({
      outcome: "publish",
      version: 3,
      supersededOwnerItems: [{ itemId: ruleId, discardedContentHash: second.contentHash }],
    });
    // The later statement is in effect at once; nothing stays open for the owner to choose.
    const ledger = readKnowledgeStore(storage);
    expect(ledger.items.get(ruleId)?.contentHash).toBe(third.contentHash);
    expect(ledger.conflicts.has(ruleId)).toBe(false);
    const types = storage.events
      .list({ limit: 100 })
      .map((event) => event.type)
      .filter((type) => type.startsWith("knowledge.store.conflict"));
    expect(types).toEqual([
      "knowledge.store.conflict.recorded",
      "knowledge.store.conflict.resolved",
    ]);
    // The earlier text stays readable in history.
    expect(new TextDecoder().decode(await readKnowledgeContent(storage, second.contentHash))).toBe(
      new TextDecoder().decode(second.bytes),
    );
  });

  it("refuses content that does not match the hash the request names", async () => {
    const storage = await project();
    const named = rule("named");
    await expect(
      writeKnowledge(storage, {
        request: ownerWrite(requestId("a"), 0, named.contentHash),
        contents: new Map([[named.contentHash, rule("other").bytes]]),
        writer: "local",
      }),
    ).rejects.toMatchObject({ code: "knowledge_content_invalid" });
    expect(readKnowledgeStore(storage).version).toBe(0);
  });

  it("acknowledges a version by its rule-set digest, including the empty store", async () => {
    const storage = await project();
    migrateToStore(storage);
    const empty = await acknowledgeKnowledge(storage, {
      sessionDigest,
      agentId,
      version: 0,
      appliedRuleIds: [],
      checkoutRuleSetDigest,
      checkoutRules: [],
    });
    const korean = rule("Respond to the owner in Korean.");
    await writeKnowledge(storage, {
      request: ownerWrite(requestId("a"), 0, korean.contentHash),
      contents: new Map([[korean.contentHash, korean.bytes]]),
      writer: "local",
    });
    const acknowledged = await acknowledgeKnowledge(storage, {
      sessionDigest,
      agentId,
      version: 1,
      appliedRuleIds: [ruleId, ruleId],
      checkoutRuleSetDigest,
      checkoutRules: [],
    });
    expect(acknowledged.ruleSetDigest).not.toBe(empty.ruleSetDigest);
    expect(acknowledged.ruleSetDigest).not.toBe(checkoutRuleSetDigest);
    expect(readKnowledgeStore(storage).acknowledgements.get(sessionDigest)).toMatchObject({
      version: 1,
      ruleSetDigest: acknowledged.ruleSetDigest,
      appliedRuleIds: [ruleId],
    });
    await expect(
      acknowledgeKnowledge(storage, {
        sessionDigest,
        agentId,
        version: 2,
        appliedRuleIds: [],
        checkoutRuleSetDigest,
        checkoutRules: [],
      }),
    ).rejects.toThrow(KnowledgeStoreError);
  });

  it("refuses applied rules that were not owner rules at the acknowledged version", async () => {
    const storage = await project();
    migrateToStore(storage);
    const korean = rule("Respond to the owner in Korean.");
    await writeKnowledge(storage, {
      request: ownerWrite(requestId("a"), 0, korean.contentHash),
      contents: new Map([[korean.contentHash, korean.bytes]]),
      writer: "local",
    });
    const skillId = `skill_${"b".repeat(24)}`;
    const skill = rule("A learned skill, not an owner rule.");
    await writeKnowledge(storage, {
      request: {
        requestId: requestId("b"),
        origin: "owner",
        baseVersion: 1,
        afterRequestIds: [],
        changes: [{ itemId: skillId, kind: "learned_skill", contentHash: skill.contentHash }],
      },
      contents: new Map([[skill.contentHash, skill.bytes]]),
      writer: "local",
    });
    await writeKnowledge(storage, {
      request: ownerWrite(requestId("c"), 2, null),
      contents: new Map(),
      writer: "local",
    });
    const unknown = `rule_${"0".repeat(24)}`;
    const acknowledge = (version: number, appliedRuleIds: string[]) =>
      acknowledgeKnowledge(storage, {
        sessionDigest,
        agentId,
        version,
        appliedRuleIds,
        checkoutRuleSetDigest,
        checkoutRules: [ruleId, skillId, unknown].map((id) => ({ ruleId: id, state: "active" })),
      });
    for (const [version, applied, named] of [
      [0, [ruleId], ruleId], // not written yet
      [3, [ruleId], ruleId], // removed
      [2, [skillId], skillId], // not an owner rule
      [2, [ruleId, unknown], unknown],
    ] as const) {
      let refused: unknown;
      try {
        await acknowledge(version, [...applied]);
      } catch (error) {
        refused = error;
      }
      expect(refused).toMatchObject({ code: "knowledge_acknowledgement_invalid" });
      expect((refused as Error).message).toBe(
        `${named} is not in version ${version}; nothing was recorded.`,
      );
      expect(readKnowledgeStore(storage).acknowledgements.get(sessionDigest)).toBeUndefined();
    }
    // A rule removed later is still in the version that held it.
    await acknowledge(2, [ruleId]);
    expect(readKnowledgeStore(storage).acknowledgements.get(sessionDigest)).toMatchObject({
      version: 2,
      appliedRuleIds: [ruleId],
    });
  });

  it("refuses applied rules the checkout does not deliver while the repository holds its rules", async () => {
    const storage = await project();
    const acknowledge = (checkoutRuleIds: string[]) =>
      acknowledgeKnowledge(storage, {
        sessionDigest,
        agentId,
        version: 0,
        appliedRuleIds: [ruleId],
        checkoutRuleSetDigest,
        checkoutRules: checkoutRuleIds.map((id) => ({ ruleId: id, state: "active" })),
      });
    await expect(acknowledge([`rule_${"b".repeat(24)}`])).rejects.toThrow(
      `${ruleId} is not in the rules this checkout delivers; nothing was recorded.`,
    );
    expect(readKnowledgeStore(storage).acknowledgements.get(sessionDigest)).toBeUndefined();
    // The store holds none of the repository's rules at any version; the checkout's set decides.
    await acknowledge([ruleId]);
    expect(readKnowledgeStore(storage).acknowledgements.get(sessionDigest)).toMatchObject({
      version: 0,
      ruleSetDigest: checkoutRuleSetDigest,
      appliedRuleIds: [ruleId],
    });
  });

  it("acknowledges the checkout's rule files while the repository holds its rules", async () => {
    // The store's versions carry none of the repository's rules, so their digest would hold every
    // session forever; the acknowledgement keeps the digest delivery named instead.
    const storage = await project();
    const acknowledged = await acknowledgeKnowledge(storage, {
      sessionDigest,
      agentId,
      version: 0,
      appliedRuleIds: [],
      checkoutRuleSetDigest,
      checkoutRules: [],
    });
    expect(acknowledged.ruleSetDigest).toBe(checkoutRuleSetDigest);
    expect(readKnowledgeStore(storage).acknowledgements.get(sessionDigest)?.ruleSetDigest).toBe(
      checkoutRuleSetDigest,
    );
  });

  it("writes nothing before the repository activates writer 20", async () => {
    const storage = await project(19);
    const korean = rule("Respond to the owner in Korean.");
    await expect(
      writeKnowledge(storage, {
        request: ownerWrite(requestId("a"), 0, korean.contentHash),
        contents: new Map([[korean.contentHash, korean.bytes]]),
        writer: "local",
      }),
    ).rejects.toMatchObject({ code: "knowledge_store_inactive" });
    await expect(
      acknowledgeKnowledge(storage, {
        sessionDigest,
        agentId,
        version: 0,
        appliedRuleIds: [],
        checkoutRuleSetDigest,
        checkoutRules: [],
      }),
    ).rejects.toThrow(KnowledgeStoreError);
    expect(readKnowledgeStore(storage).version).toBe(0);
  });

  it("holds an owner rule captured in a clone whose writer is older than the store's authority", async () => {
    // Clone A activated schema 20 and migrated the project; clone B, on the same host, is at 19.
    const cloneA = await project(20);
    const cloneB: KnowledgeStoreStorage = { ...cloneA, writableEventSchemaVersion: 19 };
    expect(knowledgeOwnerWriteRoute(cloneB)).toEqual({ route: "repository" });
    cloneA.events.append({
      eventId: "evt_knowledgemigrated01",
      projectId: cloneA.manifest.projectId,
      runId: "run_knowledgemigrate1",
      sessionId: "ses_knowledgemigrate1",
      type: "knowledge.migration.recorded",
      schemaVersion: 20,
      occurredAt: "2026-12-01T08:00:00.000Z",
      actor: { kind: "system" },
      policyVersion: sha256("lervo.knowledge-store.v1"),
      payload: {
        projectId: cloneA.manifest.projectId,
        repositoryId: cloneA.manifest.projectId,
        planId: `kmp_${"2".repeat(24)}`,
        phase: "applied",
        itemCount: 0,
        planDigest: sha256("plan"),
        storeVersion: 0,
        occurredAt: "2026-12-01T08:00:00.000Z",
      },
    });
    expect(knowledgeOwnerWriteRoute(cloneA)).toEqual({ route: "store" });
    // B neither writes the store nor its own files, which no store reader reads: it holds the rule.
    expect(knowledgeOwnerWriteRoute(cloneB)).toEqual({
      route: "held",
      reason: "knowledge_writer_upgrade_pending",
      writableEventSchemaVersion: 19,
    });
    const korean = rule("Respond to the owner in Korean.");
    await expect(
      writeKnowledge(cloneB, {
        request: ownerWrite(requestId("b"), 0, korean.contentHash),
        contents: new Map([[korean.contentHash, korean.bytes]]),
        writer: "local",
      }),
    ).rejects.toMatchObject({ code: "knowledge_store_inactive" });
    // Once the follower activates 20 in B, the held rule is retried and reaches the store.
    const upgraded: KnowledgeStoreStorage = { ...cloneA, writableEventSchemaVersion: 20 };
    expect(knowledgeOwnerWriteRoute(upgraded)).toEqual({ route: "store" });
    expect(
      await writeKnowledge(upgraded, {
        request: ownerWrite(requestId("b"), 0, korean.contentHash),
        contents: new Map([[korean.contentHash, korean.bytes]]),
        writer: "local",
      }),
    ).toMatchObject({ outcome: "publish", version: 1 });
  });

  it("keeps both rules when another process publishes between this write's read and its record", async () => {
    const storage = await project();
    const other = await SQLiteEventStore.open({
      path: storage.paths.eventDatabase,
      projectId: storage.manifest.projectId,
      writableEventSchemaVersion: 20,
    });
    const ours = rule("Ours.");
    const theirs = rule("Theirs.");
    const theirRule = `rule_${"d".repeat(24)}`;
    const racing = new Proxy(storage.events, {
      get(target, name) {
        const value = Reflect.get(target, name) as unknown;
        if (typeof value !== "function") return value;
        if (name !== "transact") return value.bind(target) as unknown;
        return (work: never) => {
          // The other process holds its content already, so its whole write lands here, between
          // what this write read and the lock it takes.
          theirPublish();
          return (value as (work: never) => unknown).call(target, work);
        };
      },
    });
    let published = false;
    const theirPublish = () => {
      if (published) return;
      published = true;
      const items = [{ itemId: theirRule, kind: "owner_rule" as const, ...theirs }];
      const digest = knowledgeManifestDigest(items);
      other.append({
        eventId: "evt_theirversion0001",
        projectId: storage.manifest.projectId,
        runId: "run_theirversion0001",
        sessionId: "ses_theirversion0001",
        type: "knowledge.version.published",
        schemaVersion: 20,
        occurredAt: "2026-12-01T07:00:00.000Z",
        actor: { kind: "system" },
        policyVersion: sha256("lervo.knowledge-store.v1"),
        payload: {
          projectId: storage.manifest.projectId,
          version: 1,
          manifestDigest: digest,
          baseVersion: 0,
          requestId: requestId("d"),
          writer: "local",
          ruleSetDigest: digest,
          itemChanges: [
            {
              itemId: theirRule,
              kind: "owner_rule",
              change: "added",
              contentHash: theirs.contentHash,
            },
          ],
          occurredAt: "2026-12-01T07:00:00.000Z",
        },
      });
    };
    const decision = await writeKnowledge(
      { ...storage, events: racing },
      {
        request: ownerWrite(requestId("a"), 0, ours.contentHash),
        contents: new Map([[ours.contentHash, ours.bytes]]),
        writer: "local",
      },
    );
    other.close();
    expect(decision).toMatchObject({ outcome: "publish", version: 2 });
    expect([...readKnowledgeStore(storage).items.keys()].sort()).toEqual(
      [ruleId, theirRule].sort(),
    );
  });
});
