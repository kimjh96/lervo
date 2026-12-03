import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import { documentFreshnessAssessmentEventId, sha256 } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { appendFreshnessMaintenanceEvent } from "../src/freshness-maintenance-events.js";

const PROJECT_ID = "prj_freshnessevents";
const roots: string[] = [];
const opened: SQLiteEventStore[] = [];
afterEach(async () => {
  for (const store of opened.splice(0)) store.close();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function storage() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-freshness-events-"));
  roots.push(root);
  const events = await SQLiteEventStore.open({
    path: resolve(root, "events.sqlite"),
    projectId: PROJECT_ID,
    writableEventSchemaVersion: 21,
  });
  opened.push(events);
  return { events, manifest: { projectId: PROJECT_ID }, writableEventSchemaVersion: 21 } as never;
}

/** One evidence recovery record, as the finding work appends it for one attempt. */
const recovery = (occurredAt: string) => ({
  type: "document.freshness.evidence.recovered" as const,
  receiptHash: sha256("the same recovery record"),
  occurredAt,
  payload: {
    findingDigest: sha256("finding"),
    documentHash: sha256("document"),
    evidenceContractHash: sha256("evidence contract"),
    outcome: "unavailable",
    predecessorCandidateId: null,
    attempt: 1,
  },
});

describe("freshness maintenance events (ADR-0706)", () => {
  it("records a recovery that recurs with the same receipt later instead of conflicting", async () => {
    const opened = await storage();
    const events = (opened as { events: SQLiteEventStore }).events;
    expect(
      appendFreshnessMaintenanceEvent({ storage: opened, ...recovery("2026-12-01T14:57:35.301Z") }),
    ).toBe(true);
    // The live lervo resident failed every cycle here with `event_id_conflict`.
    expect(
      appendFreshnessMaintenanceEvent({ storage: opened, ...recovery("2026-12-03T19:20:02.851Z") }),
    ).toBe(true);
    const recorded = events
      .list()
      .filter((event) => event.type === "document.freshness.evidence.recovered");
    expect(recorded.map((event) => event.occurredAt)).toEqual([
      "2026-12-01T14:57:35.301Z",
      "2026-12-03T19:20:02.851Z",
    ]);
    expect(new Set(recorded.map((event) => event.eventId)).size).toBe(2);
  });

  it("names an assessment by its receipt, so the assessment store finds it again", async () => {
    const opened = await storage();
    const events = (opened as { events: SQLiteEventStore }).events;
    const receiptHash = sha256("an assessment receipt that binds its assessedAt");
    appendFreshnessMaintenanceEvent({
      storage: opened,
      type: "document.freshness.assessment.recorded",
      receiptHash,
      occurredAt: "2026-12-03T19:20:02.851Z",
      payload: {
        findingDigest: sha256("finding"),
        documentHash: sha256("document"),
        evidenceContractHash: sha256("evidence contract"),
        outcome: "verified_no_change",
        dependencyDigest: sha256("dependency"),
        verificationContractHash: sha256("verification contract"),
      },
    });
    // readDocumentFreshnessAssessments reads the event back by this ID and drops the record
    // without it.
    expect(events.get(documentFreshnessAssessmentEventId(receiptHash))).toMatchObject({
      type: "document.freshness.assessment.recorded",
      payload: { receiptHash },
    });
  });

  it("keeps an exact retry of the same record idempotent", async () => {
    const opened = await storage();
    const events = (opened as { events: SQLiteEventStore }).events;
    const record = recovery("2026-12-03T19:20:02.851Z");
    appendFreshnessMaintenanceEvent({ storage: opened, ...record });
    appendFreshnessMaintenanceEvent({ storage: opened, ...record });
    expect(
      events.list().filter((event) => event.type === "document.freshness.evidence.recovered"),
    ).toHaveLength(1);
  });
});
