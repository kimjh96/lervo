import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  localProcessIdentity,
  readStoreMoveMarker,
  SQLiteEventStore,
  storeMoveMarkerPath,
  type EventDraftV1,
} from "../src/index.js";

const projectId = "prj_01234567";
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function databasePath(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-store-move-"));
  roots.push(root);
  await mkdir(resolve(root, "data"));
  return resolve(root, "data/events.sqlite");
}

function draft(index: number): EventDraftV1 {
  return {
    eventId: `evt_history_move_${index}`,
    projectId,
    runId: `run_history_move_${index}`,
    sessionId: `ses_history_move_${index}`,
    type: "run.requested",
    occurredAt: "2026-11-29T00:00:00Z",
    actor: { kind: "user" },
    schemaVersion: 1,
    policyVersion: `sha256:${"a".repeat(64)}`,
    payload: { requestDigest: `sha256:${"b".repeat(64)}`, role: "developer" },
  };
}

const moving = (role: "source" | "target") => ({
  schemaVersion: 1,
  state: "moving",
  role,
  moveId: "hmv_0123456789ab",
  startedAt: "2026-11-29T00:00:00.000Z",
  mover: localProcessIdentity(),
});

describe("the ADR-0680 history move marker", () => {
  it("refuses every write and every writable open while a move holds the store", async () => {
    const path = await databasePath();
    const store = await SQLiteEventStore.open({ path, projectId });
    try {
      store.append(draft(1));
      for (const role of ["source", "target"] as const) {
        await writeFile(storeMoveMarkerPath(path), JSON.stringify(moving(role)));
        expect(() => store.append(draft(2))).toThrow(
          expect.objectContaining({ code: "project_store_moving" }),
        );
        expect(() =>
          store.enqueue({
            eventId: "evt_history_move_1",
            destinationId: "hub:test",
            enqueuedAt: "2026-11-29T00:00:00.000Z",
          }),
        ).toThrow(expect.objectContaining({ code: "project_store_moving" }));
        await expect(SQLiteEventStore.open({ path, projectId })).rejects.toMatchObject({
          code: "project_store_moving",
        });
      }
      // Reads go on, so a mover and an operator can still inspect the held store.
      expect(store.latest()?.eventId).toBe("evt_history_move_1");
      const reader = await SQLiteEventStore.openReadOnly({ path, projectId });
      expect(reader.latest()?.eventId).toBe("evt_history_move_1");
      reader.close();
    } finally {
      store.close();
    }
  });

  it("refuses writes for good once the history moved, and treats an unreadable marker as moving", async () => {
    const path = await databasePath();
    const store = await SQLiteEventStore.open({ path, projectId });
    try {
      await writeFile(
        storeMoveMarkerPath(path),
        JSON.stringify({
          schemaVersion: 1,
          state: "moved",
          moveId: "hmv_0123456789ab",
          movedAt: "2026-11-29T00:00:00.000Z",
          toRoot: "/elsewhere",
          head: { seq: 1, eventHash: `sha256:${"c".repeat(64)}` },
        }),
      );
      expect(() => store.append(draft(1))).toThrow(
        expect.objectContaining({ code: "project_store_moved" }),
      );
      await writeFile(storeMoveMarkerPath(path), "{not json");
      expect(readStoreMoveMarker(path)).toBe("unreadable");
      expect(() => store.append(draft(1))).toThrow(
        expect.objectContaining({ code: "project_store_moving" }),
      );
      await rm(storeMoveMarkerPath(path));
      expect(readStoreMoveMarker(path)).toBeNull();
      expect(store.append(draft(1)).event.seq).toBe(1);
    } finally {
      store.close();
    }
  });
});
