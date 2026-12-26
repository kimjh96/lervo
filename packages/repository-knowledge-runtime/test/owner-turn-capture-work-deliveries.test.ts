// The day report's rule deliveries come from the knowledge store, where the hooks record them
// (ADR-0853), never from the project's own event store the resident also holds.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import { applyInitPlan, createInitPlan, loadProjectManifest } from "@lervo/project";
import { knowledgeStoreDirectory, openProjectStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { recordKnowledgeDelivery } from "../src/knowledge-store.js";
import { readOwnerRuleDayReport } from "../src/owner-rule-day-report.js";
import { emptySendBackRecord } from "../src/owner-rule-send-back-record.js";
import { updateSendBackRecord } from "../src/owner-rule-send-back-store.js";
import { runOwnerTurnCaptureWork } from "../src/owner-turn-capture-work.js";

// Fixed, since the day's report waits for the pair window after midnight UTC to pass.
const now = new Date("2026-12-06T12:00:00.000Z");
const roots: string[] = [];
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now });
  const state = await mkdtemp(resolve(tmpdir(), "lervo-day-deliveries-state-"));
  roots.push(state);
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", state);
});
afterAll(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

it("reports the deliveries the knowledge store recorded the day before", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-day-deliveries-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_day_deliveries1" }));
  const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const manifest = await loadProjectManifest(root);
  const directory = knowledgeStoreDirectory(manifest.projectId);
  await mkdir(resolve(directory, "cas"), { recursive: true });
  const events = await SQLiteEventStore.open({
    path: resolve(directory, "events.sqlite"),
    projectId: manifest.projectId,
    writableEventSchemaVersion: 29,
  });
  const artifacts = await FileSystemCas.open(resolve(directory, "cas"));
  try {
    recordKnowledgeDelivery(
      { manifest, writableEventSchemaVersion: 29, events, artifacts, close: async () => {} },
      {
        sessionDigest: sha256("session"),
        agentId: null,
        adapter: "claude",
        turnDigest: sha256("turn"),
        version: 1,
        trigger: "tool_call",
        decision: "context",
        selectedRuleIds: [`rule_${"a".repeat(24)}`],
        loadedRuleIds: [],
        omittedRules: [],
        outputCharacters: 120,
      },
      yesterday,
    );
  } finally {
    events.close();
  }
  // ADR-0945: and one break sent back, from the session records beside the turn judgments.
  await updateSendBackRecord(
    root,
    { provider: "claude", providerSessionId: "session" },
    () => ({
      record: {
        ...emptySendBackRecord("claude", yesterday),
        sendBacks: [
          {
            id: "rsb_1",
            source: "line_check",
            ruleId: `rule_${"a".repeat(24)}`,
            rule: "A rule.",
            quote: "Words.",
            path: null,
            range: null,
            foundAt: yesterday.toISOString(),
            outcome: "pending",
          },
        ],
      },
      result: null,
    }),
    { waitMs: 1000 },
  );
  const storage = await openProjectStorage(root);
  try {
    await runOwnerTurnCaptureWork({
      storage,
      provider: "claude",
      signal: new AbortController().signal,
      liveWorkPending: async () => true,
    });
  } finally {
    await storage.close();
  }
  const report = await readOwnerRuleDayReport(root, yesterday.toISOString().slice(0, 10));
  expect(report?.ruleDeliveries).toMatchObject({ status: "read", agents: [{ agentId: null }] });
  expect(report?.sendBacks).toMatchObject({
    status: "read",
    rules: [{ ruleId: `rule_${"a".repeat(24)}`, nextCall: { undelivered: 1 } }],
  });
});
