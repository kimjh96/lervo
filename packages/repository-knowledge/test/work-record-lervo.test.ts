import { describe, expect, it } from "vitest";

import { FRESH, WorkDraft } from "../src/work-record-draft.js";
import { finishWork } from "../src/work-record-moves.js";
import { ownersWork } from "../src/work-record-owner.js";
import { foldWorkLedger, LERVO, partyKey, partyName, type WorkLedger } from "../src/work-record.js";
import { orin, Room } from "./work-record-fixture.js";

// ADR-0726 decision 4 (pli_f14835b3): Lervo is a party that is read before it is written.

/** A record Lervo asked Orin for, as the release that opens one will write it. */
function lervoAsks(ledger: WorkLedger, itemId: string): WorkLedger {
  const draft = new WorkDraft(ledger, LERVO);
  draft.create({
    ...FRESH,
    itemId,
    title: "Fix the way out that let memory grow",
    doneWhen: "The next week does not grow",
    requester: LERVO,
    worker: orin,
    with: orin,
    parentId: null,
    after: [],
    state: "open",
    result: null,
    question: false,
    urgent: false,
    stopped: null,
    reviews: null,
    verdicts: [],
    createdAt: "2026-12-06T10:00:00.000Z",
  });
  const move = draft.move(itemId);
  if (!move.ok) throw new Error(move.code);
  return foldWorkLedger(move.events, ledger);
}

describe("Lervo as a party of work records", () => {
  it("is keyed and named as itself, never as an agent", () => {
    expect(partyKey(LERVO)).toBe("lervo");
    expect(partyName(LERVO)).toBe("Lervo");
    expect(partyKey(orin)).not.toBe("lervo");
  });

  it("takes the result of work it asked for, and nothing of it waits for the owner", () => {
    const room = new Room();
    const itemId = `pli_${"7".repeat(24)}`;
    room.ledger = lervoAsks(room.ledger, itemId);
    const done = room.apply(
      finishWork(room.ledger, {
        itemId,
        by: orin,
        turnItemId: itemId,
        result: { commit: null, branch: null, verdict: null, messageDigest: null },
        now: "2026-12-06T11:00:00.000Z",
      }),
    );
    expect(done.ok).toBe(true);
    // The result waits for Lervo's own check; it is not closed, and it is not the owner's.
    expect(room.record(itemId)).toMatchObject({ state: "open", with: LERVO });
    expect(ownersWork(room.ledger, "2026-12-06T12:00:00.000Z")).toEqual([]);
  });
});
