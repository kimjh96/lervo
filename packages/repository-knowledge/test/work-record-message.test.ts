import { describe, expect, it } from "vitest";

import { pendingWorkCalls } from "../src/work-record-calls.js";
import {
  EMPTY_WORK_LEDGER,
  foldWorkLedger,
  OWNER,
  type WorkAgent,
  type WorkLedger,
} from "../src/work-record.js";
import type { WorkMove } from "../src/work-record-draft.js";
import { ownerStopped, ownerWrote } from "../src/work-record-turns.js";

const noel: WorkAgent = { kind: "agent", agentId: "agt_noel", workspaceId: "wsp_room" };
const id = (n: number) => `pli_${n.toString(16).padStart(24, "0")}`;
const time = (second: number) => `2026-12-02T10:00:0${second}.000Z`;

/** The ledger as the store keeps it: each move's events at the time it happened. */
class Ledger {
  now: WorkLedger = EMPTY_WORK_LEDGER;
  apply(move: WorkMove, at: string): number {
    if (!move.ok) throw new Error(move.code);
    const events = move.events.map(
      (event) => ({ ...event, payload: { ...event.payload, occurredAt: at } }) as typeof event,
    );
    this.now = foldWorkLedger(events, this.now);
    return events.length;
  }
  message(itemId: string, saidAt: string, written = saidAt): number {
    return this.apply(
      ownerWrote(this.now, {
        agent: noel,
        itemId,
        title: "The owner's message",
        startsTurn: true,
        now: written,
        saidAt,
      }),
      written,
    );
  }
  stop(at: string): void {
    this.apply(ownerStopped(this.now, noel), at);
  }
  get stopped(): boolean {
    return this.now.holds.get("agt_noel\0wsp_room")?.reason === "stopped";
  }
}

describe("the order of the owner's messages and stops (ADR-0700)", () => {
  it("ends no stop with a message that was written before it", () => {
    const ledger = new Ledger();
    ledger.stop(time(2));
    ledger.message(id(1), time(1), time(5));
    expect(ledger.stopped).toBe(true);
    expect(pendingWorkCalls(ledger.now, time(6))).toEqual([]);
    // It is not lost: the owner's list shows it, and the owner's next word takes it up.
    expect(ledger.now.records.get(id(1))).toMatchObject({ with: OWNER, stopped: noel });
    ledger.message(id(2), time(7));
    expect(ledger.stopped).toBe(false);
    expect(ledger.now.records.get(id(1))).toMatchObject({ with: noel, stopped: null });
  });

  it("leaves a record the stop took as it is, when a message before the stop joins it", () => {
    const ledger = new Ledger();
    ledger.message(id(1), time(1));
    ledger.stop(time(3));
    ledger.message(id(2), time(2), time(5));
    expect(ledger.stopped).toBe(true);
    expect(ledger.now.records.get(id(1))).toMatchObject({ with: OWNER, stopped: noel });
    expect(ledger.now.records.size).toBe(1);
  });

  it("ends a stop with a message written after it", () => {
    const ledger = new Ledger();
    ledger.stop(time(2));
    ledger.message(id(1), time(3), time(9));
    expect(ledger.stopped).toBe(false);
  });

  it("changes nothing for a message when a later one was recorded", () => {
    const ledger = new Ledger();
    ledger.message(id(2), time(2));
    expect(ledger.message(id(1), time(1), time(5))).toBe(0);
    ledger.stop(time(6));
    ledger.message(id(3), time(7));
    expect(ledger.message(id(1), time(1), time(8))).toBe(0);
  });

  it("records one message once, also when it joined an open record", () => {
    const ledger = new Ledger();
    expect(ledger.message(id(1), time(1))).toBeGreaterThan(0);
    expect(ledger.message(id(1), time(1), time(4))).toBe(0);
    ledger.message(id(2), time(2));
    const before = ledger.now.records.get(id(1))!.revision;
    expect(ledger.message(id(2), time(2), time(5))).toBe(0);
    expect(ledger.now.records.get(id(1))!.revision).toBe(before);
    expect(ledger.now.messages.get(id(2))).toEqual({ itemId: id(1), revision: before });
  });
});
