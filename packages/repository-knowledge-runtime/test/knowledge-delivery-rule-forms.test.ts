// ADR-0853: a delivery's rule forms, call kinds, and context start are written once the writer selects schema 31,
// and left out below it with the rest of the delivery kept; the report's scan reads them. Which context
// of the session it went to is schema 34's (ADR-1021).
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
import { sha256 } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { recordKnowledgeDelivery } from "../src/knowledge-store.js";
import { scanRuleDeliveries } from "../src/rule-delivery-reads.js";

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function project(writer: 29 | 31 | 34): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-rule-forms-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_rule_forms_0001" }));
  const manifest = await loadProjectManifest(root);
  const paths = resolveProjectPaths(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: manifest.projectId,
    writableEventSchemaVersion: writer,
  });
  opened.push(events);
  return {
    manifest,
    paths,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    writableEventSchemaVersion: writer,
    close: async () => {},
  };
}

const ruleId = `rule_${"a".repeat(24)}`;

function recordedAndRead(
  storage: ProjectStorage,
  omittedRules: Parameters<typeof recordKnowledgeDelivery>[1]["omittedRules"] = [],
  place: Partial<
    Pick<Parameters<typeof recordKnowledgeDelivery>[1], "subagentDigest" | "trigger">
  > = {},
) {
  recordKnowledgeDelivery(
    storage,
    {
      sessionDigest: sha256("session"),
      agentId: null,
      adapter: "claude",
      turnDigest: sha256("turn"),
      version: 1,
      trigger: "tool_call",
      decision: "context",
      selectedRuleIds: [ruleId],
      loadedRuleIds: [],
      omittedRules,
      ruleForms: [{ ruleId, form: "id" }],
      callKinds: ["read"],
      contextStartedAt: "2026-12-21T23:00:00.000Z",
      outputCharacters: 120,
      ...place,
    },
    new Date("2026-12-22T00:00:00.000Z"),
  );
  return scanRuleDeliveries(storage, {
    from: "2026-12-22T00:00:00.000Z",
    to: "2026-12-23T00:00:00.000Z",
    afterSeq: 0,
  }).deliveries;
}

it("records the forms, the call kinds, and the context's start at schema 31", async () => {
  expect(recordedAndRead(await project(31))).toEqual([
    expect.objectContaining({
      ruleForms: [{ ruleId, form: "id" }],
      callKinds: ["read"],
      contextStartedAt: Date.parse("2026-12-21T23:00:00.000Z"),
    }),
  ]);
});

it("reads the rules a delivery says no longer apply, apart from those left out for space", async () => {
  const dropped = `rule_${"b".repeat(24)}`;
  const large = `rule_${"c".repeat(24)}`;
  const [read] = recordedAndRead(await project(31), [
    { itemId: dropped, reason: "not_applicable" },
    { itemId: large, reason: "character_limit" },
  ]);
  expect(read!.droppedRuleIds).toEqual([dropped]);
});

it("keeps the delivery without them below schema 31, where they read as unknown", async () => {
  expect(recordedAndRead(await project(29))).toEqual([
    expect.objectContaining({
      selectedRules: 1,
      ruleForms: null,
      callKinds: null,
      contextStartedAt: null,
    }),
  ]);
});

describe("which context of the session a delivery went to", () => {
  const startedAt = Date.parse("2026-12-21T23:00:00.000Z");
  const read = async (writer: 31 | 34, place: Parameters<typeof recordedAndRead>[2]) =>
    recordedAndRead(await project(writer), [], place);

  it("is recorded at schema 34, with a subagent's own start", async () => {
    expect(await read(34, { subagentDigest: sha256("agent-1") })).toEqual([
      expect.objectContaining({ context: "subagent", contextStartedAt: startedAt }),
    ]);
    expect(await read(34, { subagentDigest: null })).toEqual([
      expect.objectContaining({ context: "session", contextStartedAt: startedAt }),
    ]);
  });

  it("reads as unknown when the caller could not tell", async () => {
    expect(await read(34, {})).toEqual([
      expect.objectContaining({ context: "unknown", contextStartedAt: startedAt }),
    ]);
  });

  it("reads as unknown below schema 34, where a subagent's start is left out too", async () => {
    expect(await read(31, { subagentDigest: sha256("agent-1") })).toEqual([
      expect.objectContaining({ context: "unknown", contextStartedAt: null }),
    ]);
    expect(await read(31, { subagentDigest: null })).toEqual([
      expect.objectContaining({ context: "unknown", contextStartedAt: startedAt }),
    ]);
  });

  it("is the session's own for a launch below schema 34, since no subagent has one", async () => {
    expect(await read(31, { trigger: "launch" })).toEqual([
      expect.objectContaining({ context: "session", contextStartedAt: startedAt }),
    ]);
  });
});
