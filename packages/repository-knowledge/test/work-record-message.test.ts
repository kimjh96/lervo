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
import { ownerStopped, ownerWrote } from "../src/work-record-owner-acts.js";

const noel: WorkAgent = { kind: "agent", agentId: "agt_noel", workspaceId: "wsp_room" };
const id = (n: number) => `pli_${n.toString(16).padStart(24, "0")}`;
const at = "2026-12-02T10:00:00.000Z";

/** One agent's ledger. */
class Ledger {
  now: WorkLedger = EMPTY_WORK_LEDGER;
  apply(move: WorkMove): number {
    if (!move.ok) throw new Error(move.code);
    this.now = foldWorkLedger(move.events, this.now);
    return move.events.length;
  }
  message(itemId: string, later?: "message" | "stop"): number {
    return this.apply(
      ownerWrote(this.now, {
        agent: noel,
        itemId,
        title: "The owner's message",
        startsTurn: true,
        now: at,
        ...(later === undefined ? {} : { later }),
      }),
    );
  }
  stop(): void {
    this.apply(ownerStopped(this.now, noel));
  }
  get stopped(): boolean {
    return this.now.holds.get("agt_noel\0wsp_room")?.reason === "stopped";
  }
}

describe("the order of the owner's messages and stops (ADR-0700)", () => {
  it("ends no stop with a message that came before it", () => {
    const ledger = new Ledger();
    ledger.stop();
    ledger.message(id(1), "stop");
    expect(ledger.stopped).toBe(true);
    expect(pendingWorkCalls(ledger.now, at)).toEqual([]);
    // It is not lost: the owner's list shows it, and the owner's next word takes it up.
    expect(ledger.now.records.get(id(1))).toMatchObject({ with: OWNER, stopped: noel });
    ledger.message(id(2));
    expect(ledger.stopped).toBe(false);
    expect(ledger.now.records.get(id(1))).toMatchObject({ with: noel, stopped: null });
  });

  it("leaves a record the stop took as it is, when a message before the stop joins it", () => {
    const ledger = new Ledger();
    ledger.message(id(1));
    ledger.stop();
    ledger.message(id(2), "stop");
    expect(ledger.stopped).toBe(true);
    expect(ledger.now.records.get(id(1))).toMatchObject({ with: OWNER, stopped: noel });
    expect(ledger.now.records.size).toBe(1);
  });

  it("starts nothing for a message before a stop that could not be saved", () => {
    const ledger = new Ledger();
    ledger.message(id(1), "stop");
    expect(pendingWorkCalls(ledger.now, at)).toEqual([]);
    expect(ledger.now.records.get(id(1))).toMatchObject({ with: OWNER });
  });

  it("ends a stop with the next message", () => {
    const ledger = new Ledger();
    ledger.stop();
    ledger.message(id(1));
    expect(ledger.stopped).toBe(false);
  });

  it("changes nothing for a message when a later one came", () => {
    const ledger = new Ledger();
    ledger.message(id(2));
    expect(ledger.message(id(1), "message")).toBe(0);
    ledger.stop();
    ledger.message(id(3));
    expect(ledger.message(id(1), "message")).toBe(0);
  });

  it("records one message once, also when it joined an open record", () => {
    const ledger = new Ledger();
    expect(ledger.message(id(1))).toBeGreaterThan(0);
    expect(ledger.message(id(1))).toBe(0);
    ledger.message(id(2));
    const before = ledger.now.records.get(id(1))!.revision;
    expect(ledger.message(id(2))).toBe(0);
    expect(ledger.now.records.get(id(1))!.revision).toBe(before);
    expect(ledger.now.messages.get(id(2))).toEqual({ itemId: id(1), revision: before });
  });
});
