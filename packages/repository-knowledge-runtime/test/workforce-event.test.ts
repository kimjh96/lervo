import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import type { WorkforceEvent } from "@lervo/agent-workforce";
import { applyInitPlan, createInitPlan } from "@lervo/project";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { recordConvergenceWorkforceEvent } from "../src/workforce-event.js";

const EVENT: WorkforceEvent = {
  type: "agent.status.changed",
  occurredAt: "2026-12-31T00:00:00.000Z",
  actorAgentId: null,
  payload: {
    agentId: `agt_${"a".repeat(24)}`,
    previousStatus: "active",
    status: "suspended",
    revision: 2,
  },
};
const owed = { ...EVENT, identity: "0".repeat(32) };

let root: string;
let storage: ProjectStorage;
beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-workforce-events-"));
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_workforce_events" }));
  const opened = await openProjectStorage(root);
  await opened.close();
  const { manifest, paths, artifacts } = opened;
  // The resident writes only after an upgrade activated its schema.
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: manifest.projectId,
    writableEventSchemaVersion: 4,
  });
  storage = {
    manifest,
    paths,
    artifacts,
    events,
    writableEventSchemaVersion: 4,
    close: async () => events.close(),
  };
});
afterEach(async () => {
  await storage.close();
  await rm(root, { recursive: true, force: true });
});

describe("the resident's record of a workforce event (ADR-1189)", () => {
  it("adds nothing when the same event is handed over again", () => {
    recordConvergenceWorkforceEvent(storage, owed);
    const seq = storage.events.latest()!.seq;
    recordConvergenceWorkforceEvent(storage, owed);
    expect(storage.events.latest()).toMatchObject({
      seq,
      eventId: `evt_${owed.identity}`,
      payload: EVENT.payload,
    });
  });

  it("adds nothing when the other recorder wrote it, whose events differ", () => {
    storage.events.append({
      eventId: `evt_${owed.identity}`,
      projectId: storage.manifest.projectId,
      runId: "run_other_recorder",
      sessionId: "ses_other_recorder",
      type: EVENT.type,
      occurredAt: EVENT.occurredAt,
      actor: { kind: "system" },
      schemaVersion: 1,
      policyVersion: `sha256:${"2".repeat(64)}`,
      payload: EVENT.payload,
    });
    const seq = storage.events.latest()!.seq;
    recordConvergenceWorkforceEvent(storage, owed);
    expect(storage.events.latest()).toMatchObject({ seq, runId: "run_other_recorder" });
  });

  it("records each event that has no identity", () => {
    recordConvergenceWorkforceEvent(storage, EVENT);
    const seq = storage.events.latest()!.seq;
    recordConvergenceWorkforceEvent(storage, EVENT);
    expect(storage.events.latest()!.seq).toBe(seq + 1);
  });
});
