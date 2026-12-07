import { describe, expect, it } from "vitest";

import { assignWork } from "../src/work-record-moves.js";
import { mergedWithoutResult, recordIdsNamedIn } from "../src/work-record-merged.js";
import { foldWorkLedger } from "../src/work-record.js";
import { at, haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

const session = `sha256:${"c".repeat(64)}`;

/** The ledger after the session took the record's call: the turn is for that record. */
function calledFor(room: Room, itemId: string) {
  room.ledger = foldWorkLedger(
    [
      {
        type: "plan.work.called",
        payload: {
          itemId,
          revision: room.record(itemId).revision,
          providerSessionDigest: session,
        },
      },
    ],
    room.ledger,
  );
  return room.ledger.sessions.get(session)?.itemId ?? null;
}

const ids = (records: readonly { itemId: string }[]) => records.map(({ itemId }) => itemId);

describe("a merge that leaves a record without its commit (ADR-0748)", () => {
  it("finds the turn's own record when the pull request names none (pli_4a504f6d #1354, pli_502e7fa1 #1346)", () => {
    const room = new Room();
    const own = room.owner(yuna);
    const work = room.given(yuna, juno, own);
    const turnItemId = calledFor(room, work);
    expect(turnItemId).toBe(work);
    // Juno merged its pull request and gave no result: the record is open and holds no commit.
    expect(ids(mergedWithoutResult(room.ledger, { agent: juno, turnItemId, named: [] }))).toEqual([
      work,
    ]);
  });

  it("finds a record the turn names, whole or cut, when the turn is for another (pli_f04ac257 #1353, pli_7e2254ad #1358)", () => {
    const room = new Room();
    const own = room.owner(yuna);
    const given = (itemId: string) =>
      room.apply(
        assignWork(room.ledger, {
          itemId,
          by: yuna,
          to: juno,
          parentId: own,
          title: itemId,
          doneWhen: "merged",
          after: [],
          now: at,
        }),
      );
    const [first, second, other] = [
      "pli_f04ac257c1a2b3c4d5e6f7a8",
      "pli_7e2254ad0b1c2d3e4f5a6b7c",
      "pli_4a504f6d9e8d7c6b5a4f3e2d",
    ];
    for (const itemId of [first, second, other]) given(itemId);
    const turnItemId = calledFor(room, other);
    const named = recordIdsNamedIn([
      `gh pr merge 1353 --merge --subject "fix: closes ${first}"`,
      "Merged #1358 for pli_7e2254ad.",
    ]);
    expect(named).toEqual([first, "pli_7e2254ad"]);
    expect(ids(mergedWithoutResult(room.ledger, { agent: juno, turnItemId, named }))).toEqual([
      first,
      second,
      other,
    ]);
    expect(
      ids(mergedWithoutResult(room.ledger, { agent: juno, turnItemId: null, named: [] })),
    ).toEqual([]);
    // Seven hex digits name nothing: too short to tell records apart.
    expect(recordIdsNamedIn(["pli_f04ac25 pli_"])).toEqual([]);
  });

  it("leaves out a result that names its commit, and a record that has ended", () => {
    const room = new Room();
    const own = room.owner(yuna);
    const work = room.given(yuna, juno, own);
    const turnItemId = calledFor(room, work);
    room.done(juno, work, "a".repeat(40));
    // Its result went to Yuna with the commit: ADR-0737 section 4 sees it land.
    expect(mergedWithoutResult(room.ledger, { agent: juno, turnItemId, named: [work] })).toEqual(
      [],
    );
    expect(mergedWithoutResult(room.ledger, { agent: yuna, turnItemId, named: [work] })).toEqual(
      [],
    );
    const dropped = room.given(yuna, juno, own);
    room.drop(yuna, dropped);
    expect(
      mergedWithoutResult(room.ledger, { agent: juno, turnItemId: dropped, named: [dropped] }),
    ).toEqual([]);
  });

  it("finds a result without a commit its holder merged, and nothing another agent holds", () => {
    const room = new Room();
    const own = room.owner(yuna);
    const work = room.given(yuna, juno, own);
    room.done(juno, work);
    // Yuna holds Juno's result, which names no commit, and merged its pull request.
    expect(
      ids(mergedWithoutResult(room.ledger, { agent: yuna, turnItemId: null, named: [work] })),
    ).toEqual([work]);
    // Juno no longer holds it, and Haru never did.
    for (const agent of [juno, haru])
      expect(mergedWithoutResult(room.ledger, { agent, turnItemId: work, named: [work] })).toEqual(
        [],
      );
  });

  it("never asks a review for a commit: its result is a verdict", () => {
    const room = new Room();
    const own = room.owner(yuna);
    const work = room.given(yuna, juno, own);
    room.done(juno, work, "b".repeat(40));
    const review = room.review(yuna, orin, own, work);
    expect(
      mergedWithoutResult(room.ledger, { agent: orin, turnItemId: review, named: [review] }),
    ).toEqual([]);
  });
});
