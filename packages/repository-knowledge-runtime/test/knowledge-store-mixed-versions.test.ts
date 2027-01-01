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
  initialKnowledgeRuleProfile,
  knowledgeRuleProfile,
  knowledgeRuleSetDigest,
  serializeKnowledgeRuleProfile,
  sha256,
} from "@lervo/repository-knowledge";
import { afterEach, expect, it } from "vitest";

import {
  readKnowledgeStore,
  recordKnowledgeDelivery,
  writeKnowledge,
} from "../src/knowledge-store.js";
import { acknowledgeKnowledge } from "../src/knowledge-acknowledgement.js";
import { readDeliverableKnowledgeRules } from "../src/knowledge-store-reads.js";
import { measureKnowledgeStoreUse } from "../src/knowledge-use.js";

// ADR-0692: a repository that activated writer 19 by hand under 0.76.0 already holds schema 19
// knowledge events; 0.77 continues the same store at schema 20.

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const ruleId = `rule_${"a".repeat(24)}`;
// A session under 0.76.0, and one after the upgrade.
const earlier = `sha256:${"7".repeat(64)}`;
const later = `sha256:${"8".repeat(64)}`;
const agentId = `agt_${"c".repeat(24)}`;

async function events(root: string) {
  const store = await SQLiteEventStore.open({
    path: resolveProjectPaths(root).eventDatabase,
    projectId: (await loadProjectManifest(root)).projectId,
    writableEventSchemaVersion: 20,
  });
  opened.push(store);
  return store;
}

async function project(): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-knowledge-mixed-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_knowledge_mixed1" }));
  const paths = resolveProjectPaths(root);
  const artifacts = await FileSystemCas.open(paths.cas);
  return {
    manifest: await loadProjectManifest(root),
    paths,
    events: await events(root),
    artifacts,
    writableEventSchemaVersion: 20,
    close: async () => {},
  };
}

/** An event exactly as 0.76.0 wrote it: schema 19, and a delivery without adapter or decision. */
function shipped(
  storage: ProjectStorage,
  type: string,
  payload: Record<string, unknown>,
  schemaVersion: 19 | 20 = 19,
) {
  const id = sha256(JSON.stringify([type, payload])).slice(7, 39);
  storage.events.append({
    eventId: `evt_${id}`,
    projectId: storage.manifest.projectId,
    runId: `run_${id}`,
    sessionId: `ses_${id}`,
    type,
    schemaVersion,
    occurredAt: String(payload.occurredAt),
    actor: { kind: "system" },
    policyVersion: sha256("lervo.knowledge-store.v1"),
    payload,
  } as Parameters<ProjectStorage["events"]["append"]>[0]);
}

it("folds schema 19 history and schema 20 writes in one store, in order, after a reopen", async () => {
  const storage = await project();
  shipped(storage, "knowledge.delivery.acknowledged", {
    sessionDigest: earlier,
    agentId,
    version: 0,
    ruleSetDigest: knowledgeRuleSetDigest([]),
    appliedRuleIds: [],
    occurredAt: "2026-12-01T01:00:00.000Z",
  });
  shipped(storage, "knowledge.delivery.recorded", {
    sessionDigest: earlier,
    agentId,
    turnDigest: sha256("turn-19"),
    version: 0,
    trigger: "session_start",
    selectedRuleIds: [ruleId],
    loadedRuleIds: [ruleId],
    omittedRules: [],
    outputCharacters: 120,
    occurredAt: "2026-12-01T01:00:01.000Z",
  });

  const bytes = new TextEncoder().encode("# Rule\n\nRespond to the owner in Korean.\n");
  const contentHash = sha256(bytes);
  await writeKnowledge(storage, {
    request: {
      requestId: `kwr_${"a".repeat(24)}`,
      origin: "owner",
      baseVersion: 0,
      afterRequestIds: [],
      changes: [{ itemId: ruleId, kind: "owner_rule", contentHash }],
    },
    contents: new Map([[contentHash, bytes]]),
    writer: "local",
  });
  const acknowledged = await acknowledgeKnowledge(storage, {
    sessionDigest: later,
    agentId,
    version: 1,
    appliedRuleIds: [ruleId],
    checkoutRuleSetDigest: sha256("checkout rules"),
    checkoutRules: [{ ruleId, state: "active" }],
    now: new Date("2026-12-01T02:00:00.000Z"),
  });
  recordKnowledgeDelivery(
    storage,
    {
      sessionDigest: later,
      agentId: null,
      adapter: "claude",
      turnDigest: sha256("turn-20"),
      version: 1,
      trigger: "tool_call",
      decision: "context",
      selectedRuleIds: [ruleId],
      loadedRuleIds: [ruleId],
      omittedRules: [],
      outputCharacters: 140,
    },
    new Date("2026-12-01T02:00:01.000Z"),
  );

  const versions = storage.events
    .list({ afterSeq: 0, limit: 50 })
    .filter((event) => event.type.startsWith("knowledge."))
    .map((event) => event.schemaVersion);
  expect(versions.slice(0, 2)).toEqual([19, 19]);
  expect(new Set(versions.slice(2))).toEqual(new Set([20]));

  const fold = (view: ProjectStorage) => {
    const ledger = readKnowledgeStore(view);
    return {
      version: ledger.version,
      ruleSetDigest: ledger.versions.at(-1)?.ruleSetDigest,
      acknowledgements: [earlier, later].map((digest) => ledger.acknowledgements.get(digest)),
      use: measureKnowledgeStoreUse(view),
    };
  };
  const live = fold(storage);
  // The repository still holds its rules, so the acknowledgement keeps its checkout's digest.
  expect(acknowledged.ruleSetDigest).toBe(sha256("checkout rules"));
  expect(live).toMatchObject({
    version: 1,
    ruleSetDigest: knowledgeRuleSetDigest([{ itemId: ruleId, kind: "owner_rule", contentHash }]),
    acknowledgements: [
      { version: 0, ruleSetDigest: knowledgeRuleSetDigest([]) },
      { version: 1, ruleSetDigest: acknowledged.ruleSetDigest },
    ],
  });
  // The 0.76.0 delivery names no adapter; it is counted, under `unknown`.
  expect(live.use.byAdapter).toMatchObject({
    claude: { loaded: 1, used: 1 },
    unknown: { loaded: 1, used: 0 },
  });

  const reopened = { ...storage, events: await events(resolve(storage.paths.repositoryRoot)) };
  expect(fold(reopened)).toEqual(live);
});

it("folds a rule_profile version without changing the rules, their digest, or delivery", async () => {
  // The lifecycle that writes profiles ships later; 0.77 is the release that must read them.
  const storage = await project();
  const root = storage.paths.repositoryRoot;
  shipped(
    storage,
    "knowledge.migration.recorded",
    {
      projectId: storage.manifest.projectId,
      repositoryId: storage.manifest.projectId,
      planId: `kmp_${"2".repeat(24)}`,
      phase: "applied",
      itemCount: 0,
      planDigest: sha256("plan"),
      storeVersion: 0,
      occurredAt: "2026-12-01T01:00:00.000Z",
    },
    20,
  );
  const write = async (
    letter: string,
    baseVersion: number,
    kind: "owner_rule" | "rule_profile",
    itemId: string,
    text: string,
  ) => {
    const bytes = new TextEncoder().encode(text);
    const contentHash = sha256(bytes);
    await writeKnowledge(storage, {
      request: {
        requestId: `kwr_${letter.repeat(24)}`,
        origin: "owner",
        baseVersion,
        afterRequestIds: [],
        changes: [{ itemId, kind, contentHash }],
      },
      contents: new Map([[contentHash, bytes]]),
      writer: "local",
    });
  };
  const text = "# Rule\n\nRespond to the owner in Korean.\n";
  await write("a", 0, "owner_rule", ruleId, text);
  const view = async () => {
    const ledger = readKnowledgeStore(storage);
    const deliverable = await readDeliverableKnowledgeRules(storage, root);
    return {
      ruleSetDigest: ledger.ruleSetDigest,
      authority: deliverable.authority,
      rules: deliverable.rules.map((rule) => [rule.ruleId, rule.contentHash]),
      deliverableDigest: deliverable.ruleSetDigest,
    };
  };
  const before = await view();
  expect(before.authority).toBe("store");
  expect(before.rules).toHaveLength(1);

  // A profile that says what the text says changes no rule and no delivery.
  const profile = initialKnowledgeRuleProfile(knowledgeRuleProfile(ruleId, text, sha256(text))!);
  await write(
    "b",
    1,
    "rule_profile",
    `profile_${"a".repeat(24)}`,
    new TextDecoder().decode(serializeKnowledgeRuleProfile(profile)),
  );
  const ledger = readKnowledgeStore(storage);
  expect(ledger.version).toBe(2);
  expect(ledger.items.get(`profile_${"a".repeat(24)}`)?.kind).toBe("rule_profile");
  expect(
    storage.events
      .list({ afterSeq: 0, limit: 50 })
      .filter((event) => event.type === "knowledge.version.published")
      .map((event) => event.schemaVersion),
  ).toEqual([20, 20]);
  expect(await view()).toEqual(before);

  // A profile that cannot be read never falls back to the text's frontmatter, which could deliver
  // a dormant rule as active: the rule is unreadable instead (Orin, #872).
  await write("c", 2, "rule_profile", `profile_${"a".repeat(24)}`, '{"state":"dormant"}\n');
  const unreadable = await readDeliverableKnowledgeRules(storage, root);
  expect(unreadable.rules).toEqual([]);
  expect(unreadable.unreadable).toEqual([ruleId]);
});
