// ADR-0728: a delivery of the rules a hosted launch put in the system prompt is recorded with the
// `launch` trigger once the writer selects schema 23, and as `session_start` below it.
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
import { afterEach, expect, it } from "vitest";

import { recordKnowledgeDelivery } from "../src/knowledge-store.js";

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function project(writer: 22 | 23): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-launch-trigger-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_launch_trigger1" }));
  const paths = resolveProjectPaths(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: (await loadProjectManifest(root)).projectId,
    writableEventSchemaVersion: writer,
  });
  opened.push(events);
  return {
    manifest: await loadProjectManifest(root),
    paths,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    writableEventSchemaVersion: writer,
    close: async () => {},
  };
}

function recordLaunch(storage: ProjectStorage) {
  const ruleId = `rule_${"a".repeat(24)}`;
  recordKnowledgeDelivery(
    storage,
    {
      sessionDigest: sha256("session"),
      agentId: null,
      adapter: "claude",
      turnDigest: sha256("launch"),
      version: 1,
      trigger: "launch",
      decision: "context",
      selectedRuleIds: [ruleId],
      loadedRuleIds: [ruleId],
      omittedRules: [],
      outputCharacters: 120,
    },
    new Date("2026-12-06T00:00:00.000Z"),
  );
  return storage.events
    .list({ afterSeq: 0, limit: 10, types: ["knowledge.delivery.recorded"] })
    .map((event) => ({
      schemaVersion: event.schemaVersion,
      trigger: (event.payload as { trigger: string }).trigger,
    }));
}

it("records the launch trigger at schema 23", async () => {
  expect(recordLaunch(await project(23))).toEqual([{ schemaVersion: 23, trigger: "launch" }]);
});

it("keeps session_start below schema 23, so no reader meets a trigger it refuses", async () => {
  expect(recordLaunch(await project(22))).toEqual([
    { schemaVersion: 21, trigger: "session_start" },
  ]);
});
