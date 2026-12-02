import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import type { CapturedCommitment } from "@lervo/repository-knowledge-runtime";
import type { AgentCommitmentWokenEventPayload } from "@lervo/schemas";
import { afterEach, describe, expect, it } from "vitest";

import {
  CapturedWake,
  capturedWakeMessage,
  type CapturedWakeCheck,
  type CapturedWakePorts,
} from "../src/captured-wake.js";
import {
  capturedWakeAttentionItems,
  noteCapturedWakeMiss,
  readCapturedWakeMisses,
} from "../src/captured-wake-attention.js";
import { WOKEN_RECORDS, wokenIn } from "../src/captured-wake-resident.js";
import { DELIVERY_ATTEMPTS } from "../src/event-resume.js";

const ROOT = "/repository";
const commitment: CapturedCommitment = {
  itemId: `memory_${"a".repeat(24)}`,
  agentId: `agt_${"b".repeat(24)}`,
  workspaceId: `wsp_${"c".repeat(24)}`,
  subject: "parser/merge",
  contentHash: `sha256:${"d".repeat(64)}`,
};

/** Ports over an event store that takes records only while `writable`, and a store of wakes. */
function harness(options: { waking?: readonly CapturedCommitment[]; running?: boolean } = {}) {
  let clock = Date.parse("2026-12-02T00:00:00.000Z");
  const state = {
    writable: true,
    deliverable: true,
    records: [] as AgentCommitmentWokenEventPayload[],
    delivered: [] as { itemId: string; message: string; deliveryId: string }[],
    misses: [] as ({ reason: string; itemIds: readonly string[] } | null)[],
    reports: [] as string[],
    advance: (ms: number) => {
      clock += ms;
    },
  };
  let id = 0;
  const ports: CapturedWakePorts = {
    repositories: async () => [ROOT],
    repositoryOf: async () => ROOT,
    // What the resident's check reads: a version with a record no longer wakes.
    check: async (): Promise<CapturedWakeCheck> => {
      const recorded = new Set(state.records.map((record) => record.itemId));
      const waking = (options.waking ?? [commitment]).filter((each) => !recorded.has(each.itemId));
      return waking.length === 0 ? { status: "idle" } : { status: "checked", waking };
    },
    running: async () => options.running ?? false,
    record: async (_root, payload) => {
      if (!state.writable) return "unavailable";
      state.records.push(payload);
      return "recorded";
    },
    deliver: async (each, message, deliveryId) => {
      if (!state.deliverable) return false;
      state.delivered.push({ itemId: each.itemId, message, deliveryId });
      return true;
    },
    noteMiss: async (_root, miss) => {
      state.misses.push(miss);
      return true;
    },
    watchQueue: () => () => undefined,
    queued: async () => false,
    report: (_root, message) => state.reports.push(message),
    schedule: () => () => undefined,
    newId: () => `delivery-${++id}`,
    now: () => new Date(clock),
  };
  return { state, wake: new CapturedWake(ports) };
}

describe("the wake of a captured commitment's holder (ADR-0696)", () => {
  it("wakes the holder once, recording the wake before it delivers it", async () => {
    const { state, wake } = harness();
    await wake.start();
    await wake.look();
    await wake.look();
    expect(state.records).toEqual([
      expect.objectContaining({ itemId: commitment.itemId, contentHash: commitment.contentHash }),
    ]);
    expect(state.delivered).toEqual([
      {
        itemId: commitment.itemId,
        message: capturedWakeMessage(commitment),
        deliveryId: state.records[0]!.deliveryId,
      },
    ]);
    // Done with the repository: the second look does not read it again.
    expect(state.misses).toEqual([null]);
  });

  // Orin's criterion 2 (rule_71ba2fb3): no silent skip, no repeated wake.
  it("wakes no one while its record cannot be written, raises attention, and wakes once after", async () => {
    const { state, wake } = harness();
    state.writable = false;
    await wake.start();
    const retry = await wake.look();
    expect(state.delivered).toEqual([]);
    expect(state.misses).toEqual([{ reason: "record_unwritable", itemIds: [commitment.itemId] }]);
    expect(state.reports.join("\n")).toContain(commitment.itemId);
    expect(retry).toBe(60_000);
    // Before the retry is due, the repository is not looked at again.
    await wake.look();
    expect(state.misses).toHaveLength(1);
    // Still unwritable when due: still no wake, the miss stays, and the next retry backs off.
    state.advance(60_000);
    expect(await wake.look()).toBe(120_000);
    expect(state.delivered).toEqual([]);
    expect(state.misses.at(-1)).toEqual({
      reason: "record_unwritable",
      itemIds: [commitment.itemId],
    });
    // Writable again: one record, one delivery, and the attention record is removed.
    state.writable = true;
    state.advance(120_000);
    await wake.look();
    state.advance(15 * 60_000);
    await wake.look();
    expect(state.records).toHaveLength(1);
    expect(state.delivered).toHaveLength(1);
    expect(state.misses.at(-1)).toBeNull();
  });

  it("leaves a holder whose turn runs to that turn's Stop, recording nothing", async () => {
    const { state, wake } = harness({ running: true });
    await wake.start();
    await wake.look();
    expect(state.records).toEqual([]);
    expect(state.delivered).toEqual([]);
    expect(state.misses).toEqual([null]);
  });

  it("tries a recorded wake's delivery again under its recorded ID, up to the bound", async () => {
    const { state, wake } = harness();
    state.deliverable = false;
    await wake.start();
    await wake.look();
    expect(state.records).toHaveLength(1);
    for (let attempt = 1; attempt < DELIVERY_ATTEMPTS; attempt++) {
      state.advance(15 * 60_000);
      await wake.look();
    }
    expect(state.reports.at(-1)).toContain(`after ${DELIVERY_ATTEMPTS} attempts`);
    state.deliverable = true;
    state.advance(15 * 60_000);
    await wake.look();
    // Given up and recorded: never recorded or delivered again.
    expect(state.records).toHaveLength(1);
    expect(state.delivered).toEqual([]);
  });

  it("delivers a retried wake under the ID its record names", async () => {
    const { state, wake } = harness();
    state.deliverable = false;
    await wake.start();
    await wake.look();
    state.deliverable = true;
    state.advance(60_000);
    await wake.look();
    expect(state.delivered.map(({ deliveryId }) => deliveryId)).toEqual([
      state.records[0]!.deliveryId,
    ]);
  });
});

describe("the owner's record of wakes that wait", () => {
  const roots: string[] = [];
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  it("keeps the first miss's time, names the commitments, and goes when a look wakes again", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-captured-wake-"));
    roots.push(root);
    const first = new Date("2026-12-02T00:00:00.000Z");
    const later = new Date("2026-12-02T00:05:00.000Z");
    const miss = { reason: "record_unwritable" as const, itemIds: [commitment.itemId] };
    expect(await noteCapturedWakeMiss(root, miss, first)).toBe(true);
    expect(await noteCapturedWakeMiss(root, miss, later)).toBe(true);
    const kept = await readCapturedWakeMisses(root);
    expect(kept).toEqual({
      reason: "record_unwritable",
      commitmentIds: [commitment.itemId],
      since: first.toISOString(),
      lastAt: later.toISOString(),
    });
    expect(capturedWakeAttentionItems(kept)).toEqual([
      expect.objectContaining({
        kind: "commitment_wake_unrecorded",
        state: "action_required",
        reason: "record_unwritable",
        commitmentIds: [commitment.itemId],
        since: first.toISOString(),
      }),
    ]);
    expect(await noteCapturedWakeMiss(root, null, later)).toBe(true);
    expect(await readCapturedWakeMisses(root)).toBeNull();
    expect(capturedWakeAttentionItems(null)).toEqual([]);
  });
});

describe("the wake records a look reads", () => {
  const now = new Date("2026-12-02T12:00:00.000Z");
  const records = (count: number, occurredAt: string) =>
    Array.from({ length: count }, (_, index) => ({
      payload: {
        itemId: `memory_${String(index).padStart(24, "0")}`,
        contentHash: "sha256:x",
        occurredAt,
      },
    }));
  const events = (list: ReturnType<typeof records>) =>
    ({ list: () => [...list].reverse(), listNewestFirst: () => list }) as never;

  it("names each woken version, and reads a full list still inside the window as unreadable", () => {
    const few = wokenIn({ events: events(records(2, now.toISOString())) }, now);
    expect(few).toEqual(
      new Set([`memory_${"0".repeat(24)}@sha256:x`, `memory_${"0".repeat(23)}1@sha256:x`]),
    );
    // A full read may have missed a record of a version that still wakes: nothing wakes then.
    expect(wokenIn({ events: events(records(WOKEN_RECORDS, now.toISOString())) }, now)).toBeNull();
    // A full read whose oldest record left the window holds every record that still matters.
    const old = "2026-11-30T12:00:00.000Z";
    expect(wokenIn({ events: events(records(WOKEN_RECORDS, old)) }, now)?.size).toBe(WOKEN_RECORDS);
  });
});
