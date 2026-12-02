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
import { DELIVERY_ATTEMPTS } from "../src/commitment-delivery.js";

const ROOT = "/repository";
const commitment: CapturedCommitment = {
  itemId: `memory_${"a".repeat(24)}`,
  agentId: `agt_${"b".repeat(24)}`,
  workspaceId: `wsp_${"c".repeat(24)}`,
  subject: "parser/merge",
  contentHash: `sha256:${"d".repeat(64)}`,
  retiredWait: null,
};

/** Ports over an event store that takes records only while `writable`, and a store of wakes. */
function harness(
  options: {
    waking?: readonly CapturedCommitment[];
    running?: boolean;
    /** Records already in the event store, as a resident that started again finds them. */
    records?: AgentCommitmentWokenEventPayload[];
  } = {},
) {
  let clock = Date.parse("2026-12-02T00:00:00.000Z");
  const state = {
    writable: true,
    deliverable: true,
    records: options.records ?? ([] as AgentCommitmentWokenEventPayload[]),
    delivered: [] as { itemId: string; message: string; deliveryId: string }[],
    misses: [] as ({ reason: string; itemIds: readonly string[] } | null)[],
    failed: [] as string[][],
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
    noteDeliveryFailed: async (_root, itemIds) => {
      state.failed.push([...itemIds]);
      return true;
    },
    watchQueue: () => () => undefined,
    queued: async () => false,
    report: (_root, message) => state.reports.push(message),
    schedule: () => () => undefined,
    newId: () => `delivery-${++id}`,
    now: () => new Date(clock),
  };
  return { state, ports, wake: new CapturedWake(ports) };
}

describe("the wake of a captured commitment's holder (ADR-0696)", () => {
  it("wakes the holder once, delivering the wake before it records it", async () => {
    const { state, wake } = harness();
    await wake.start();
    await wake.look();
    await wake.look();
    expect(state.delivered).toEqual([
      {
        itemId: commitment.itemId,
        message: capturedWakeMessage(commitment),
        deliveryId: "delivery-1",
      },
    ]);
    expect(state.records).toEqual([
      expect.objectContaining({
        itemId: commitment.itemId,
        contentHash: commitment.contentHash,
        deliveryId: "delivery-1",
      }),
    ]);
    // Done with the repository: the second look does not read it again.
    expect(state.misses).toEqual([null]);
    expect(state.failed).toEqual([]);
  });

  // Orin's criterion 2 (rule_71ba2fb3): no silent skip, no repeated wake.
  it("wakes once while its record cannot be written, raises attention, and records it later", async () => {
    const { state, wake } = harness();
    state.writable = false;
    await wake.start();
    const retry = await wake.look();
    expect(state.delivered).toHaveLength(1);
    expect(state.misses).toEqual([{ reason: "record_unwritable", itemIds: [commitment.itemId] }]);
    expect(state.reports.join("\n")).toContain(commitment.itemId);
    expect(retry).toBe(60_000);
    // Still unwritable when due: no second wake, the miss stays, and the next retry backs off.
    state.advance(60_000);
    expect(await wake.look()).toBe(120_000);
    expect(state.delivered).toHaveLength(1);
    expect(state.misses.at(-1)).toEqual({
      reason: "record_unwritable",
      itemIds: [commitment.itemId],
    });
    // Writable again: the record is written under the delivered ID, and the attention goes.
    state.writable = true;
    state.advance(120_000);
    await wake.look();
    expect(state.records).toEqual([expect.objectContaining({ deliveryId: "delivery-1" })]);
    expect(state.delivered).toHaveLength(1);
    expect(state.misses.at(-1)).toBeNull();
  });

  // Orin's must-fix on #934: a wake is never lost between its delivery and its record.
  it("delivers at most once more when the resident starts again before the record is written", async () => {
    const first = harness();
    first.state.writable = false;
    await first.wake.start();
    await first.wake.look();
    expect(first.state.delivered).toHaveLength(1);
    expect(first.state.records).toEqual([]);
    // The resident starts again: nothing was recorded, so the wake is delivered once more.
    const again = harness();
    await again.wake.start();
    await again.wake.look();
    await again.wake.look();
    expect(again.state.delivered).toHaveLength(1);
    expect(again.state.records).toHaveLength(1);
    // And once recorded, a resident that starts again wakes no one for that version.
    const later = harness({ records: again.state.records });
    await later.wake.start();
    await later.wake.look();
    expect(later.state.delivered).toEqual([]);
  });

  // Haru on #934: capture writes its version before it removes the queued turn.
  it("keeps looking at a repository whose capture finishes during a look", async () => {
    let captured = false;
    let changed: (() => void) | null = null;
    const { state, ports } = harness();
    const wake = new CapturedWake({
      ...ports,
      // The store read sees no commitment; capture finishes right after it, removing the turn.
      check: async () => {
        const seen: CapturedWakeCheck = captured
          ? { status: "checked", waking: [commitment] }
          : { status: "idle" };
        if (!captured) {
          captured = true;
          changed?.();
        }
        return seen;
      },
      queued: async () => !captured,
      watchQueue: (_root, onChange) => {
        changed = onChange;
        return () => undefined;
      },
    });
    await wake.wake("session-1");
    await wake.look();
    await wake.look();
    expect(state.delivered.map(({ itemId }) => itemId)).toEqual([commitment.itemId]);
  });

  it("leaves a holder whose turn runs to that turn's Stop, delivering nothing", async () => {
    const { state, wake } = harness({ running: true });
    await wake.start();
    await wake.look();
    expect(state.records).toEqual([]);
    expect(state.delivered).toEqual([]);
    expect(state.misses).toEqual([null]);
  });

  it("raises delivery_failed past the bound, keeps trying, and records the wake it delivers", async () => {
    const { state, wake } = harness();
    state.deliverable = false;
    await wake.start();
    await wake.look();
    for (let attempt = 1; attempt < DELIVERY_ATTEMPTS; attempt++) {
      state.advance(15 * 60_000);
      await wake.look();
    }
    expect(state.records).toEqual([]);
    expect(state.failed).toEqual([[commitment.itemId]]);
    expect(state.reports.join("\n")).toContain(
      `after ${DELIVERY_ATTEMPTS} attempts; raising delivery_failed`,
    );
    // Not dropped: a later attempt delivers it, under the same ID, then records it and clears.
    state.advance(15 * 60_000);
    await wake.look();
    expect(state.delivered).toEqual([]);
    state.deliverable = true;
    state.advance(15 * 60_000);
    await wake.look();
    expect(state.delivered.map(({ deliveryId }) => deliveryId)).toEqual(["delivery-1"]);
    expect(state.records.map(({ deliveryId }) => deliveryId)).toEqual(["delivery-1"]);
    expect(state.failed.at(-1)).toEqual([]);
  });

  it("delivers a retried wake under one ID, and records that ID", async () => {
    const { state, wake } = harness();
    state.deliverable = false;
    await wake.start();
    await wake.look();
    state.deliverable = true;
    state.advance(60_000);
    await wake.look();
    expect(state.delivered.map(({ deliveryId }) => deliveryId)).toEqual(["delivery-1"]);
    expect(state.records.map(({ deliveryId }) => deliveryId)).toEqual(["delivery-1"]);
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
