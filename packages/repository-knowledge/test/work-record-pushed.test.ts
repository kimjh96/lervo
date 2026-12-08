// ADR-0789: a record lands by the heads its agent pushed, whichever way the merge happened.
import { describe, expect, it } from "vitest";

import { landingCommits, resultsLanded } from "../src/work-record-landed.js";
import { landedPushOf, pushedHeadEvents, pushTarget } from "../src/work-record-pushed.js";
import type { WorkPushedHead } from "../src/work-record.js";
import { at, juno, orin, Room, yuna } from "./work-record-fixture.js";

const head = (commit: string, branch = "juno/work"): WorkPushedHead => ({
  commit: commit.repeat(40),
  ref: `refs/heads/${branch}`,
});

/** Juno's turn for `itemId` ended after these pushes. */
function pushed(room: Room, itemId: string | null, heads: readonly WorkPushedHead[]) {
  const events = pushedHeadEvents(room.ledger, { agent: juno, itemId, heads });
  room.apply({ ok: true, itemId: itemId ?? "", events });
  return events;
}

function given() {
  const room = new Room();
  const work = room.given(yuna, juno, room.owner(yuna));
  return { room, work };
}

describe("a record that lands by its pushed heads (ADR-0789)", () => {
  it("calls its agent once after a web or gh api merge put a pushed head on main", () => {
    const { room, work } = given();
    const [first, second] = [head("a"), head("b")];
    expect(pushed(room, work, [first, first, second])).toHaveLength(2);
    // A head the record keeps is never kept twice.
    expect(pushed(room, work, [second])).toEqual([]);
    expect(landingCommits(room.ledger)).toEqual([first.commit, second.commit]);
    // Nothing on main yet: no look calls anyone.
    expect(resultsLanded(room.ledger, new Set(), { now: at }).events).toEqual([]);
    // The pull request merged through the web interface or `gh api`: no command of the turn says
    // so, only Git, which now holds the second head on the default branch.
    const before = room.record(work).revision;
    room.apply(resultsLanded(room.ledger, new Set([second.commit]), { now: at }));
    const record = room.record(work);
    expect(record).toMatchObject({ state: "open", revision: before + 1 });
    expect(room.pending().map(({ itemId }) => itemId)).toContain(work);
    expect(landedPushOf(room.ledger, record)).toEqual(second);
    expect(room.ledger.pushed.get(work)).toEqual({
      heads: [],
      landed: { ...second, revision: record.revision },
    });
    // Its heads are cleared, so the next look asks Git nothing and calls nobody again.
    expect(landingCommits(room.ledger)).toEqual([]);
    expect(resultsLanded(room.ledger, new Set([second.commit]), { now: at }).events).toEqual([]);
  });

  it("keeps a review turn's pushes with the record it reviews", () => {
    const { room, work } = given();
    const review = room.review(juno, orin, work, work);
    expect(pushTarget(room.ledger, review, juno)?.itemId).toBe(work);
    const events = pushed(room, review, [head("c")]);
    expect(
      events.map((event) => event.type === "plan.work.pushed" && event.payload.itemId),
    ).toEqual([work]);
  });

  it("keeps nothing for a record with a result commit, another agent's record, or no record", () => {
    const { room, work } = given();
    expect(pushTarget(room.ledger, work, orin)).toBeNull();
    expect(pushed(room, null, [head("d")])).toEqual([]);
    expect(room.done(juno, work, "e".repeat(40)).ok).toBe(true);
    expect(pushed(room, work, [head("d")])).toEqual([]);
  });

  it("calls nobody for a record its agent no longer holds or that was stopped", () => {
    const handed = given();
    pushed(handed.room, handed.work, [head("f")]);
    // Juno sent a result without a commit, so Yuna holds the record now.
    expect(handed.room.done(juno, handed.work).ok).toBe(true);
    expect(landingCommits(handed.room.ledger)).toEqual([]);
    const held = resultsLanded(handed.room.ledger, new Set([head("f").commit]), { now: at });
    expect(held.events).toEqual([]);
    const stopped = given();
    pushed(stopped.room, stopped.work, [head("1")]);
    stopped.room.stop(juno);
    expect(stopped.room.record(stopped.work).stopped).not.toBeNull();
    const look = resultsLanded(stopped.room.ledger, new Set([head("1").commit]), { now: at });
    expect(look.events).toEqual([]);
  });
});
