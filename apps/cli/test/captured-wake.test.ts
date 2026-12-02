import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import type { CapturedCommitment } from "@lervo/repository-knowledge-runtime";
import type {
  AgentCommitmentWakeDeliveredEventPayload,
  AgentCommitmentWokenEventPayload,
} from "@lervo/schemas";
import { afterEach, describe, expect, it } from "vitest";

import {
  CapturedWake,
  capturedWakeMessage,
  type CapturedWakeCheck,
  type CapturedWakeMissNote,
  type CapturedWakePorts,
} from "../src/captured-wake.js";
import {
  capturedWakeAttentionItems,
  noteCapturedWakeMiss,
  readCapturedWakeMisses,
} from "../src/captured-wake-attention.js";
import { WOKEN_RECORDS, wakeRecords } from "../src/captured-wake-resident.js";
import { DELIVERY_ATTEMPTS } from "../src/event-resume.js";

const ROOT = "/repository";
const commitment: CapturedCommitment = {
  itemId: `memory_${"a".repeat(24)}`,
  agentId: `agt_${"b".repeat(24)}`,
  workspaceId: `wsp_${"c".repeat(24)}`,
  subject: "parser/merge",
  contentHash: `sha256:${"d".repeat(64)}`,
};

/**
 * A store of wake records and delivery confirmations that outlives a resident, and ports over it:
 * the record is taken only while `writable`, and the holder's session takes the line only while
 * `deliverable`. A second `CapturedWake` over the same store is the resident after a restart.
 */
function store(options: { running?: boolean } = {}) {
  let clock = Date.parse("2026-12-02T00:00:00.000Z");
  const state = {
    writable: true,
    deliverable: true,
    /** Whether the commitment is still open at its version. */
    open: true,
    records: [] as AgentCommitmentWokenEventPayload[],
    confirmations: [] as AgentCommitmentWakeDeliveredEventPayload[],
    delivered: [] as { itemId: string; message: string; deliveryId: string }[],
    misses: [] as (readonly CapturedWakeMissNote[])[],
    reports: [] as string[],
    advance: (ms: number) => {
      clock += ms;
    },
  };
  let id = 0;
  const ports: CapturedWakePorts = {
    repositories: async () => [ROOT],
    repositoryOf: async () => ROOT,
    // What the resident's check reads: a recorded version no longer wakes anew, and one no
    // confirmation names is delivered again while its commitment is open at that version.
    check: async (): Promise<CapturedWakeCheck> => {
      if (!state.open) return { status: "idle" };
      const record = state.records.find((each) => each.itemId === commitment.itemId);
      if (record === undefined) return { status: "checked", waking: [commitment], undelivered: [] };
      const confirmed = state.confirmations.some((each) => each.deliveryId === record.deliveryId);
      return confirmed
        ? { status: "idle" }
        : {
            status: "checked",
            waking: [],
            undelivered: [{ commitment, deliveryId: record.deliveryId }],
          };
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
    confirm: async (_root, payload) => {
      state.confirmations.push(payload);
      return "recorded";
    },
    noteMiss: async (_root, misses) => {
      state.misses.push(misses);
      return true;
    },
    watchQueue: () => () => undefined,
    queued: async () => false,
    report: (_root, message) => state.reports.push(message),
    schedule: () => () => undefined,
    newId: () => `delivery-${++id}`,
    now: () => new Date(clock),
  };
  return { state, ports, resident: () => new CapturedWake(ports) };
}

/** A resident over a fresh store. */
function harness(options: { running?: boolean } = {}) {
  const made = store(options);
  return { ...made, wake: made.resident() };
}

/** Lets each delivery retry fall due, until it has failed `DELIVERY_ATTEMPTS` times. */
async function failEveryAttempt(wake: CapturedWake, state: ReturnType<typeof store>["state"]) {
  for (let attempt = 1; attempt < DELIVERY_ATTEMPTS; attempt++) {
    state.advance(15 * 60_000);
    await wake.look();
  }
}

describe("the wake of a captured commitment's holder (ADR-0696)", () => {
  it("wakes the holder once, recording the wake before it delivers it, and confirms it", async () => {
    const { state, wake } = harness();
    await wake.start();
    await wake.look();
    await wake.look();
    expect(state.records).toEqual([
      expect.objectContaining({ itemId: commitment.itemId, contentHash: commitment.contentHash }),
    ]);
    const deliveryId = state.records[0]!.deliveryId;
    expect(state.delivered).toEqual([
      { itemId: commitment.itemId, message: capturedWakeMessage(commitment), deliveryId },
    ]);
    expect(state.confirmations).toEqual([
      expect.objectContaining({ itemId: commitment.itemId, deliveryId }),
    ]);
    // Done with the repository: the second look does not read it again.
    expect(state.misses).toEqual([[]]);
  });

  // Orin's criterion 2 (rule_71ba2fb3): no silent skip, no repeated wake.
  it("wakes no one while its record cannot be written, raises attention, and wakes once after", async () => {
    const { state, wake } = harness();
    state.writable = false;
    await wake.start();
    const retry = await wake.look();
    expect(state.delivered).toEqual([]);
    expect(state.misses).toEqual([[{ reason: "record_unwritable", itemIds: [commitment.itemId] }]]);
    expect(state.reports.join("\n")).toContain(commitment.itemId);
    expect(retry).toBe(60_000);
    // Before the retry is due, the repository is not looked at again.
    await wake.look();
    expect(state.misses).toHaveLength(1);
    // Still unwritable when due: still no wake, the miss stays, and the next retry backs off.
    state.advance(60_000);
    expect(await wake.look()).toBe(120_000);
    expect(state.delivered).toEqual([]);
    expect(state.misses.at(-1)).toEqual([
      { reason: "record_unwritable", itemIds: [commitment.itemId] },
    ]);
    // Writable again: one record, one delivery, and the attention record is removed.
    state.writable = true;
    state.advance(120_000);
    await wake.look();
    state.advance(15 * 60_000);
    await wake.look();
    expect(state.records).toHaveLength(1);
    expect(state.delivered).toHaveLength(1);
    expect(state.misses.at(-1)).toEqual([]);
  });

  it("leaves a holder whose turn runs to that turn's Stop, recording nothing", async () => {
    const { state, wake } = harness({ running: true });
    await wake.start();
    await wake.look();
    expect(state.records).toEqual([]);
    expect(state.delivered).toEqual([]);
    expect(state.misses).toEqual([[]]);
  });

  // Orin's must-fix: a recorded wake is never lost between its record and its delivery.
  it("delivers a wake recorded before a restart exactly once, under its recorded ID", async () => {
    const { state, resident } = store();
    state.deliverable = false;
    const before = resident();
    await before.start();
    await before.look();
    expect(state.records).toHaveLength(1);
    expect(state.delivered).toEqual([]);
    // The resident stops here, with the wake recorded and not delivered; a new one starts.
    state.deliverable = true;
    const after = resident();
    await after.start();
    await after.look();
    await after.look();
    const deliveryId = state.records[0]!.deliveryId;
    expect(state.delivered.map((each) => each.deliveryId)).toEqual([deliveryId]);
    expect(state.confirmations.map((each) => each.deliveryId)).toEqual([deliveryId]);
    // Once confirmed, no later resident delivers it again, and nothing new is recorded.
    const again = resident();
    await again.start();
    await again.look();
    expect(state.delivered).toHaveLength(1);
    expect(state.records).toHaveLength(1);
  });

  it("raises delivery_failed after 8 failed deliveries, keeps trying, and clears it on delivery", async () => {
    const { state, wake } = harness();
    state.deliverable = false;
    await wake.start();
    await wake.look();
    await failEveryAttempt(wake, state);
    expect(state.reports.join("\n")).toContain(`after ${DELIVERY_ATTEMPTS} attempts`);
    expect(state.misses.at(-1)).toEqual([
      { reason: "delivery_failed", itemIds: [commitment.itemId] },
    ]);
    // Still tried every 15 minutes: the first delivery that lands confirms it and clears the item.
    state.deliverable = true;
    state.advance(15 * 60_000);
    await wake.look();
    expect(state.delivered.map((each) => each.deliveryId)).toEqual([state.records[0]!.deliveryId]);
    expect(state.confirmations).toHaveLength(1);
    expect(state.misses.at(-1)).toEqual([]);
    state.advance(15 * 60_000);
    await wake.look();
    expect(state.delivered).toHaveLength(1);
  });

  it("raises delivery_failed again for a wake still failing after a restart, and drops a closed one", async () => {
    const { state, resident } = store();
    state.deliverable = false;
    const before = resident();
    await before.start();
    await before.look();
    const after = resident();
    await after.start();
    await after.look();
    await failEveryAttempt(after, state);
    expect(state.misses.at(-1)).toEqual([
      { reason: "delivery_failed", itemIds: [commitment.itemId] },
    ]);
    // The holder finished it meanwhile: the queued wake is dropped and the item clears.
    state.open = false;
    await after.start();
    await after.look();
    expect(state.misses.at(-1)).toEqual([]);
    state.deliverable = true;
    state.advance(15 * 60_000);
    await after.look();
    expect(state.delivered).toEqual([]);
  });

  it("does not deliver again in the same resident when the confirmation could not be kept", async () => {
    const { state, ports } = store();
    const wake = new CapturedWake({ ...ports, confirm: async () => "unavailable" });
    await wake.start();
    await wake.look();
    await wake.start();
    await wake.look();
    expect(state.delivered).toHaveLength(1);
    expect(state.reports.join("\n")).toContain("was not confirmed");
  });
});

describe("the owner's record of wakes that wait", () => {
  const roots: string[] = [];
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  it("keeps each reason's first time, names the commitments, and goes when a look wakes again", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-captured-wake-"));
    roots.push(root);
    const first = new Date("2026-12-02T00:00:00.000Z");
    const later = new Date("2026-12-02T00:05:00.000Z");
    const unwritable = { reason: "record_unwritable" as const, itemIds: [commitment.itemId] };
    const failed = { reason: "delivery_failed" as const, itemIds: [commitment.itemId] };
    expect(await noteCapturedWakeMiss(root, [unwritable], first)).toBe(true);
    expect(await noteCapturedWakeMiss(root, [unwritable, failed], later)).toBe(true);
    const kept = await readCapturedWakeMisses(root);
    expect(kept).toEqual([
      {
        reason: "record_unwritable",
        commitmentIds: [commitment.itemId],
        since: first.toISOString(),
        lastAt: later.toISOString(),
      },
      {
        reason: "delivery_failed",
        commitmentIds: [commitment.itemId],
        since: later.toISOString(),
        lastAt: later.toISOString(),
      },
    ]);
    expect(capturedWakeAttentionItems(kept)).toEqual([
      expect.objectContaining({
        kind: "commitment_wake_missed",
        itemId: "commitment_wake_missed_record_unwritable",
        state: "action_required",
        reason: "record_unwritable",
        commitmentIds: [commitment.itemId],
        since: first.toISOString(),
      }),
      expect.objectContaining({
        kind: "commitment_wake_missed",
        itemId: "commitment_wake_missed_delivery_failed",
        reason: "delivery_failed",
      }),
    ]);
    expect(await noteCapturedWakeMiss(root, [], later)).toBe(true);
    expect(await readCapturedWakeMisses(root)).toEqual([]);
    expect(capturedWakeAttentionItems(null)).toEqual([]);
  });
});

describe("the wake records a look reads", () => {
  const now = new Date("2026-12-02T12:00:00.000Z");
  const wakes = (count: number, occurredAt: string) =>
    Array.from({ length: count }, (_, index) => ({
      payload: {
        itemId: `memory_${String(index).padStart(24, "0")}`,
        contentHash: "sha256:x",
        deliveryId: `delivery-${index}`,
        occurredAt,
      },
    }));
  const events = (woken: ReturnType<typeof wakes>, delivered: ReturnType<typeof wakes> = []) =>
    ({
      list: ({ types }: { types: string[] }) =>
        [...(types[0] === "agent.commitment.woken" ? woken : delivered)].reverse(),
      listNewestFirst: ({ types }: { types: string[] }) =>
        types[0] === "agent.commitment.woken" ? woken : delivered,
    }) as never;
  const key = (index: number) => `memory_${String(index).padStart(24, "0")}@sha256:x`;

  it("pairs each wake with its confirmation, counting one that waits in the pending marker", () => {
    const woken = wakes(3, now.toISOString());
    const read = wakeRecords(
      { events: events(woken, [woken[0]!]) },
      [{ type: "agent.commitment.wake_delivered", payload: woken[1]!.payload }],
      now,
    );
    expect(read?.recorded).toEqual(
      new Map([
        [key(0), "delivery-0"],
        [key(1), "delivery-1"],
        [key(2), "delivery-2"],
      ]),
    );
    expect(read?.confirmed).toEqual(new Set([key(0), key(1)]));
  });

  it("reads a full list still inside the window as unreadable", () => {
    // A full read may have missed a record of a version that still wakes: nothing wakes then.
    expect(
      wakeRecords({ events: events(wakes(WOKEN_RECORDS, now.toISOString())) }, [], now),
    ).toBeNull();
    expect(
      wakeRecords({ events: events([], wakes(WOKEN_RECORDS, now.toISOString())) }, [], now),
    ).toBeNull();
    // A full read whose oldest record left the window holds every record that still matters.
    const old = "2026-11-30T12:00:00.000Z";
    expect(wakeRecords({ events: events(wakes(WOKEN_RECORDS, old)) }, [], now)?.recorded.size).toBe(
      WOKEN_RECORDS,
    );
  });
});
