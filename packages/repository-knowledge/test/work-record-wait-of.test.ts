import { describe, expect, it } from "vitest";

import { recordWait } from "../src/work-record-wait-of.js";
import { waitForRecord } from "../src/work-record-waits.js";
import { landingCommits, resultsLanded } from "../src/work-record-landed.js";
import { LERVO, sameParty, type WorkParty } from "../src/work-record.js";
import { at, haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

/**
 * pli_06d53379 on 2026-12-06: the worker's review approved before any result, the requester sent
 * the first result back, and the second, without a commit, was covered by no approval while the
 * review was closed.
 */
function uncoveredResult() {
  const room = new Room();
  const root = room.owner(yuna);
  const work = room.given(yuna, juno, root);
  const review = room.review(juno, orin, work, work);
  expect(room.done(orin, review, null, "approve").ok).toBe(true);
  expect(room.done(juno, work).ok).toBe(true);
  expect(room.send(yuna, work).ok).toBe(true);
  expect(room.done(juno, work).ok).toBe(true);
  return { room, root, work, review };
}

/** Who made each change of a move. */
const authors = (move: { readonly events: readonly { type: string; payload: object }[] }) =>
  move.events.flatMap(({ type, payload }) =>
    type === "plan.work.changed" ? [(payload as { by: WorkParty }).by] : [],
  );

const shownIn = (move: ReturnType<Room["end"]>) =>
  move.ok ? move.events.filter(({ type }) => type === "plan.work.shown").length : -1;

describe("the wait of a record (ADR-0737)", () => {
  it("names a result no approval covers while no review is open, and a new review ends it", () => {
    const { room, root, work, review } = uncoveredResult();
    expect(room.record(work)).toMatchObject({ with: yuna, state: "open" });
    expect(recordWait(room.ledger, room.record(work))).toBe("approval");
    // Its review is closed, so sending it back is refused; a new review is the way.
    expect(room.send(yuna, review)).toMatchObject({ ok: false, code: "work_ended" });
    room.review(yuna, orin, root, work);
    expect(recordWait(room.ledger, room.record(work))).toBe("review");
  });

  it("does not show a result again after a turn for the owner's words (pli_c9fdfb64)", () => {
    const { room, root, work } = uncoveredResult();
    room.end(yuna, root);
    const after = room.record(root);
    // The owner writes again; that turn is shown nothing, and the result is not unseen again.
    room.owner(yuna);
    room.end(yuna, root, { shown: [] });
    expect(room.record(root)).toMatchObject({ urgent: false });
    // Only the owner's message changed it: no call to show the same result, and no step of rule 2.
    expect(room.record(root)).toMatchObject({ again: false });
    expect(room.record(root).revision).toBe(after.revision + 1);
    expect(recordWait(room.ledger, room.record(root))).toBe("record");
    expect(room.record(work)).toMatchObject({ with: yuna, state: "open" });
  });

  it("writes what a holder was shown only when its revision or wait changes", () => {
    const { room, root } = uncoveredResult();
    expect(shownIn(room.end(yuna, root))).toBe(1);
    expect(shownIn(room.end(yuna, root))).toBe(0);
  });

  it("does not judge by rule 2 a turn on a record that waits for its approval", () => {
    const { room, work } = uncoveredResult();
    // Its call is delivered, so nothing but the wait keeps rule 2 from judging the end.
    room.deliver({ itemId: work, revision: room.record(work).callRevision, agent: yuna });
    room.end(yuna, work, { shown: [] });
    expect(room.record(work)).toMatchObject({ with: yuna, again: false, state: "open" });
  });

  it("names the landing of an approved commit only when Git was read", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const commit = "d".repeat(40);
    expect(room.done(juno, work, commit).ok).toBe(true);
    const record = room.record(work);
    expect(recordWait(room.ledger, record)).toBeNull();
    expect(recordWait(room.ledger, record, new Set())).toBe("landing");
    expect(recordWait(room.ledger, record, new Set([commit]))).toBeNull();
  });

  it("lets a worker wait for a record it is not linked to, as a merge waits for a release", () => {
    // 2026-12-06: merge holds were plain records with nothing they waited for, so each turn end
    // was judged as stopped work and climbed to Yuna (Mira pli_69e5e96b, Noel pli_62bc2d6e).
    const room = new Room();
    const root = room.owner(yuna);
    const release = room.given(yuna, haru, root);
    const merge = room.given(yuna, juno, root);
    const plain = room.given(yuna, orin, root);
    room.calls();
    const waits = waitForRecord(room.ledger, { itemId: merge, agent: juno, forItemId: release });
    expect(room.apply(waits).ok).toBe(true);
    expect(recordWait(room.ledger, room.record(merge))).toBe("record");
    // Its worker's turn ends are not judged while the release is open; a plain record's are.
    room.end(juno, merge, { shown: [] });
    room.end(orin, plain, { shown: [] });
    expect(room.record(merge)).toMatchObject({ with: juno, again: false });
    expect(room.record(plain)).toMatchObject({ again: true });
    // Only its own worker may say so, and never for a record that waits for it.
    expect(
      waitForRecord(room.ledger, { itemId: merge, agent: orin, forItemId: release }),
    ).toMatchObject({ ok: false, code: "work_not_yours" });
    const back = waitForRecord(room.ledger, { itemId: release, agent: haru, forItemId: merge });
    expect(back).toMatchObject({ ok: false, code: "work_circle" });
    // The release ends, and the merge's worker is called on it.
    expect(room.done(haru, release).ok).toBe(true);
    expect(room.done(yuna, release).ok).toBe(true);
    expect(recordWait(room.ledger, room.record(merge))).toBeNull();
    expect(room.pending().map(({ itemId }) => itemId)).toContain(merge);
  });

  /** A result rule 2 sent up to the owner, as eight were on 2026-12-06. */
  function ownerHeld(commit: string | null) {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    for (let round = 0; round < 8; round += 1) {
      const holder = room.record(work).with;
      if (holder.kind !== "agent") break;
      const move = sameParty(holder, juno)
        ? room.done(juno, work, commit)
        : room.send(holder, work);
      expect(move.ok).toBe(true);
    }
    expect(room.record(work)).toMatchObject({ with: { kind: "owner" }, state: "open" });
    return { room, work };
  }

  it("closes a result the owner holds once its approved commit is on the default branch", () => {
    const commit = "e".repeat(40);
    const { room, work } = ownerHeld(commit);
    expect(landingCommits(room.ledger)).toEqual([commit]);
    expect(resultsLanded(room.ledger, new Set(), { now: at }).events).toEqual([]);
    const closed = resultsLanded(room.ledger, new Set([commit]), { now: at });
    room.apply(closed);
    expect(room.record(work)).toMatchObject({ state: "done" });
    expect(room.ledger.causes.get(work)).toBe("landed");
    // Lervo closed it from what Git said, and called its worker; the owner did neither (pli_28645ebe).
    expect(authors(closed).length).toBeGreaterThan(0);
    expect(new Set(authors(closed).map(({ kind }) => kind))).toEqual(new Set(["lervo"]));
    expect(room.ledger.causedBy.get(work)).toEqual(LERVO);
  });

  it("closes no result without a commit, and none the owner stopped", () => {
    const { room, work } = ownerHeld(null);
    expect(resultsLanded(room.ledger, new Set(["f".repeat(40)]), { now: at }).events).toEqual([]);
    expect(room.record(work)).toMatchObject({ state: "open" });
    const stopped = new Room();
    const root = stopped.owner(yuna);
    const lead = stopped.given(yuna, haru, root);
    const held = stopped.given(haru, juno, lead);
    const commit = "1".repeat(40);
    expect(stopped.done(juno, held, commit).ok).toBe(true);
    stopped.stop(haru);
    expect(resultsLanded(stopped.ledger, new Set([commit]), { now: at }).events).toEqual([]);
  });

  it("calls an agent that holds a landed result once, and closes nothing it holds", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const commit = "2".repeat(40);
    expect(room.done(juno, work, commit).ok).toBe(true);
    // Yuna's turn is shown it before the merge: it waits for its landing, and she leaves it.
    room.end(yuna, root, { onMain: new Set(), ending: { kind: "failed" } });
    expect(room.ledger.shown.get(work)).toMatchObject({ wait: "landing" });
    const called = resultsLanded(room.ledger, new Set([commit]), { now: at });
    room.apply(called);
    expect(room.record(work)).toMatchObject({ state: "open", with: yuna });
    expect(room.ledger.causes.get(work)).toBe("ready");
    expect(authors(called)).toEqual([LERVO]);
    // Once: the change is new, so a second look finds nothing it was shown waiting.
    expect(resultsLanded(room.ledger, new Set([commit]), { now: at }).events).toEqual([]);
  });
});
