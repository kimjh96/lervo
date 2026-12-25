import { describe, expect, it } from "vitest";

import { returnWork, SEND_BACKS_WITHOUT_A_COMMIT } from "../src/work-record-answers.js";
import { workChangedElsewhere } from "../src/work-record-elsewhere.js";
import { delegateHolds } from "../src/work-record-for-owner.js";
import { dropWork } from "../src/work-record-drop.js";
import { finishWork, handWork, heldResult } from "../src/work-record-moves.js";
import { changedForOwner, OWNER, type WorkAgent, type WorkRecord } from "../src/work-record.js";
import { at, haru, juno, Room, yuna } from "./work-record-fixture.js";

const NO_RESULT = { commit: null, branch: null, verdict: null, messageDigest: null } as const;

/** The same agent in another conversation, as a session that gives its result there would be. */
const elsewhere = (agent: WorkAgent): WorkAgent => ({ ...agent, workspaceId: "wsp_other" });

/** Work the owner asked of `worker`, which stopped at the top and now waits for the owner. */
function heldByOwner(worker: WorkAgent): { room: Room; itemId: string } {
  const room = new Room();
  const itemId = room.owner(worker);
  room.end(worker, itemId);
  room.calls();
  room.end(worker, itemId);
  expect(room.record(itemId)).toMatchObject({ with: OWNER, result: null, stopped: null });
  return { room, itemId };
}

/**
 * A result of work `requester` gave `worker`, sent back once more than results without a commit go
 * back to their worker (ADR-0905), so rule 2 sent it past every agent above it to the owner.
 */
function resultHeldByOwner(requester: WorkAgent, worker: WorkAgent) {
  const room = new Room();
  const root = room.owner(requester);
  const itemId = room.given(requester, worker, root);
  for (let round = 0; round <= SEND_BACKS_WITHOUT_A_COMMIT; round += 1) {
    room.done(worker, itemId);
    room.send(requester, itemId);
  }
  expect(room.record(itemId)).toMatchObject({ with: OWNER, requester });
  expect(room.record(itemId).result).not.toBeNull();
  return { room, itemId };
}

const take = (room: Room, itemId: string, by: WorkAgent, ownerDelegate?: boolean) =>
  room.apply(
    finishWork(room.ledger, {
      itemId,
      by,
      turnItemId: null,
      result: NO_RESULT,
      now: at,
      ...(ownerDelegate === undefined ? {} : { ownerDelegate }),
    }),
  );
const sendBack = (room: Room, itemId: string, by: WorkAgent, ownerDelegate?: boolean) =>
  room.apply(
    returnWork(room.ledger, {
      itemId,
      by,
      ...(ownerDelegate === undefined ? {} : { ownerDelegate }),
    }),
  );
const hand = (room: Room, itemId: string, by: WorkAgent, to: WorkAgent, ownerDelegate?: boolean) =>
  room.apply(
    handWork(room.ledger, {
      itemId,
      by,
      to,
      ...(ownerDelegate === undefined ? {} : { ownerDelegate }),
    }),
  );
const drop = (room: Room, itemId: string, by: WorkAgent, ownerDelegate?: boolean) =>
  room.apply(
    dropWork(room.ledger, {
      itemId,
      by,
      aside: false,
      ...(ownerDelegate === undefined ? {} : { ownerDelegate }),
    }),
  );

const refusal = (move: ReturnType<Room["apply"]>) => (move.ok ? "ok" : move.code);

describe("the owner's delegate (ADR-0765)", () => {
  it("takes a result the owner holds for the owner, which no agent outside its line may", () => {
    const { room, itemId } = resultHeldByOwner(yuna, juno);
    expect(refusal(take(room, itemId, haru))).toBe("work_not_yours");
    expect(refusal(take(room, itemId, haru, false))).toBe("work_not_yours");
    expect(heldResult(room.ledger, room.record(itemId), haru)).toBe(false);
    expect(heldResult(room.ledger, room.record(itemId), haru, true)).toBe(true);
    expect(refusal(take(room, itemId, haru, true))).toBe("ok");
    expect(room.record(itemId).state).toBe("done");
    expect(room.ledger.forOwner.has(itemId)).toBe(true);
  });

  it("leaves the mark off what the requester takes as its own", () => {
    const { room, itemId } = resultHeldByOwner(yuna, juno);
    expect(refusal(take(room, itemId, yuna))).toBe("ok");
    expect(room.ledger.forOwner.has(itemId)).toBe(false);
  });

  it("never takes or sends back its own result", () => {
    const { room, itemId } = resultHeldByOwner(yuna, juno);
    expect(heldResult(room.ledger, room.record(itemId), juno, true)).toBe(false);
    expect(refusal(take(room, itemId, juno, true))).not.toBe("ok");
    expect(refusal(sendBack(room, itemId, juno, true))).toBe("work_not_yours");
    expect(room.record(itemId).state).toBe("open");
  });

  it("never takes or sends back its own result from another conversation either", () => {
    const { room, itemId } = resultHeldByOwner(haru, yuna);
    expect(heldResult(room.ledger, room.record(itemId), elsewhere(yuna), true)).toBe(false);
    expect(refusal(take(room, itemId, elsewhere(yuna), true))).not.toBe("ok");
    expect(refusal(sendBack(room, itemId, elsewhere(yuna), true))).toBe("work_not_yours");
    expect(room.record(itemId).state).toBe("open");
  });

  it("leaves the mark off a result the worker gives from another conversation", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const itemId = room.given(yuna, juno, root);
    expect(room.ask(juno, itemId, OWNER).ok).toBe(true);
    expect(room.record(itemId).with).toEqual(OWNER);
    expect(room.done(elsewhere(juno), itemId).ok).toBe(true);
    expect(room.record(itemId).result).not.toBeNull();
    expect(room.ledger.forOwner.has(itemId)).toBe(false);
  });

  it("sends work that stopped at the top back to its worker for the owner; the worker's next change ends the mark", () => {
    const { room, itemId } = heldByOwner(juno);
    expect(refusal(sendBack(room, itemId, yuna))).toBe("work_not_yours");
    expect(refusal(sendBack(room, itemId, yuna, true))).toBe("ok");
    expect(room.record(itemId)).toMatchObject({ with: juno, result: null, state: "open" });
    expect(room.ledger.forOwner.has(itemId)).toBe(true);
    expect(room.done(juno, itemId).ok).toBe(true);
    expect(room.ledger.forOwner.has(itemId)).toBe(false);
  });

  it("sends its own repeat that went up to the owner back to the worker, as the owner would (pli_bd3de1ae)", () => {
    const room = new Room();
    const itemId = room.given(yuna, juno, room.owner(yuna));
    for (let round = 0; round < 2; round += 1) {
      room.calls();
      room.end(juno, itemId);
      room.calls();
      room.end(juno, itemId);
      expect(room.record(itemId)).toMatchObject({ with: yuna, result: null });
      expect(refusal(sendBack(room, itemId, yuna))).toBe("ok");
    }
    // Sent back twice with nothing new: the second went one step up, to the owner.
    expect(room.record(itemId).with).toEqual(OWNER);
    expect(refusal(sendBack(room, itemId, yuna, true))).toBe("ok");
    expect(room.record(itemId)).toMatchObject({ with: juno, result: null, state: "open" });
    expect(room.record(itemId).sentBack?.by).toEqual([yuna]);
  });

  // pli_d3efbea2: the worker's turns ended twice with nothing, rule 2 moved the record up to its
  // requester, and the requester sent it back without a commit a second time. Sending that to the
  // worker would loop for ever at two empty turns a round, so it goes up; a commit keeps it below.
  it("sends a second send-back after the worker's empty ends up unless it names a new commit (pli_d3efbea2)", () => {
    const room = new Room();
    const itemId = room.given(yuna, juno, room.owner(yuna));
    const stall = () => {
      room.calls();
      room.end(juno, itemId);
      room.calls();
      room.end(juno, itemId);
      expect(room.record(itemId)).toMatchObject({ with: yuna, result: null, stopped: null });
    };
    stall();
    expect(refusal(sendBack(room, itemId, yuna))).toBe("ok");
    expect(room.record(itemId).with).toEqual(juno);
    stall();
    expect(refusal(room.send(yuna, itemId, "c-fix"))).toBe("ok");
    expect(room.record(itemId)).toMatchObject({
      with: juno,
      sentBack: { commit: "c-fix", by: [yuna] },
    });
    stall();
    expect(refusal(sendBack(room, itemId, yuna))).toBe("ok");
    expect(room.record(itemId)).toMatchObject({ with: OWNER, worker: juno, result: null });
  });

  // Without the refusal the requester's next send-back took it down again, and round, while the
  // owner never touched it (Bora, pli_99a0979b).
  it("refuses a repeat that went up to the owner from anyone but the delegate, and moves nothing", () => {
    const room = new Room();
    const itemId = room.given(yuna, juno, room.owner(yuna));
    for (let round = 0; round < 2; round += 1) {
      room.calls();
      room.end(juno, itemId);
      room.calls();
      room.end(juno, itemId);
      expect(refusal(sendBack(room, itemId, yuna))).toBe("ok");
    }
    expect(room.record(itemId).with).toEqual(OWNER);
    const held = room.record(itemId);
    expect(refusal(sendBack(room, itemId, yuna))).toBe("work_with_owner");
    expect(refusal(sendBack(room, itemId, yuna, false))).toBe("work_with_owner");
    expect(room.record(itemId)).toEqual(held);
  });

  it("refuses a repeated hand-over of work it sent up to the owner from anyone but the delegate", () => {
    const room = new Room();
    const itemId = room.given(yuna, juno, room.owner(yuna));
    expect(refusal(hand(room, itemId, yuna, haru))).toBe("ok");
    room.calls();
    room.end(haru, itemId);
    room.calls();
    room.end(haru, itemId);
    expect(room.record(itemId)).toMatchObject({ with: yuna, worker: haru });
    // Handed again with nothing new: it went one step up, past yuna to the owner.
    expect(refusal(hand(room, itemId, yuna, juno))).toBe("ok");
    expect(room.record(itemId)).toMatchObject({ with: OWNER, worker: haru });
    const held = room.record(itemId);
    expect(refusal(hand(room, itemId, yuna, juno))).toBe("work_with_owner");
    expect(room.record(itemId)).toEqual(held);
    expect(refusal(hand(room, itemId, yuna, juno, true))).toBe("ok");
    expect(room.record(itemId)).toMatchObject({ with: juno, worker: juno });
  });

  it("hands work the owner holds again although it handed it before, as the owner would", () => {
    const { room, itemId } = heldByOwner(juno);
    expect(refusal(hand(room, itemId, yuna, haru, true))).toBe("ok");
    room.calls();
    room.end(haru, itemId);
    room.calls();
    room.end(haru, itemId);
    expect(room.record(itemId)).toMatchObject({ with: OWNER, worker: haru });
    expect(refusal(hand(room, itemId, yuna, juno, true))).toBe("ok");
    expect(room.record(itemId)).toMatchObject({ with: juno, worker: juno, state: "open" });
    expect(room.record(itemId).handedBy).toEqual([yuna]);
  });

  it("drops it for the owner", () => {
    const { room, itemId } = heldByOwner(juno);
    expect(refusal(drop(room, itemId, yuna))).toBe("work_not_yours");
    expect(refusal(drop(room, itemId, yuna, true))).toBe("ok");
    expect(room.record(itemId).state).toBe("cancelled");
    expect(room.ledger.forOwner.has(itemId)).toBe(true);
    // The worker's other sessions are told who dropped it, and that it was for the owner.
    const told = workChangedElsewhere(room.ledger, {
      agent: { ...juno, workspaceId: "wsp_other" },
      turnItemId: null,
      from: { after: 0 },
    });
    expect(told.map(({ change, by, forOwner }) => [change, by, forOwner])).toEqual([
      ["dropped", yuna, true],
    ]);
  });

  it("drops its own work the owner holds as its worker, unmarked", () => {
    const { room, itemId } = heldByOwner(yuna);
    expect(refusal(drop(room, itemId, yuna, true))).toBe("ok");
    expect(room.record(itemId).state).toBe("cancelled");
    expect(room.ledger.forOwner.has(itemId)).toBe(false);
  });

  it("leaves what the owner stopped to the owner", () => {
    const room = new Room();
    const itemId = room.owner(juno);
    expect(room.stop(juno).ok).toBe(true);
    const record = room.record(itemId);
    expect(record.with).toEqual(OWNER);
    expect(record.stopped).not.toBeNull();
    expect(delegateHolds(record, true)).toBe(false);
    expect(refusal(drop(room, itemId, yuna, true))).not.toBe("ok");
    expect(refusal(sendBack(room, itemId, yuna, true))).not.toBe("ok");
    expect(room.record(itemId).state).toBe("open");
  });

  it("acts only on what the owner holds", () => {
    const room = new Room();
    const root = room.owner(juno);
    const record = room.record(root);
    expect(record.with).toEqual(juno);
    expect(delegateHolds(record, true)).toBe(false);
    expect(refusal(drop(room, root, yuna, true))).toBe("work_not_yours");
  });
});

describe("changedForOwner (ADR-0765)", () => {
  const { room, itemId } = heldByOwner(juno);
  const before = room.record(itemId);
  const after: WorkRecord = { ...before, state: "done" };

  it("marks an agent's change of what the owner held, made neither as worker nor as requester", () => {
    expect(changedForOwner(before, after, yuna)).toBe(true);
  });

  it("does not mark a change by anyone else, or of what the owner did not hold", () => {
    expect(changedForOwner(undefined, after, yuna)).toBe(false);
    expect(changedForOwner({ ...before, with: haru }, after, yuna)).toBe(false);
    expect(changedForOwner(before, after, OWNER)).toBe(false);
    expect(changedForOwner(before, after, juno)).toBe(false);
    expect(changedForOwner({ ...before, requester: yuna }, after, yuna)).toBe(false);
  });

  it("compares the agent, not its conversation", () => {
    expect(changedForOwner(before, after, elsewhere(juno))).toBe(false);
    expect(changedForOwner({ ...before, requester: yuna }, after, elsewhere(yuna))).toBe(false);
    expect(changedForOwner(before, { ...before, with: yuna }, elsewhere(yuna))).toBe(false);
    expect(changedForOwner(before, after, elsewhere(yuna))).toBe(true);
  });

  it("does not mark a change that leaves the record open with the agent that made it", () => {
    expect(changedForOwner(before, { ...before, with: yuna }, yuna)).toBe(false);
    expect(changedForOwner(before, { ...before, with: juno }, yuna)).toBe(true);
  });
});
