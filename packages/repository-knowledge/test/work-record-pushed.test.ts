// ADR-0789: a record lands by the heads its agent pushed, whichever way the merge happened.
import { describe, expect, it } from "vitest";

import { landingCommits, resultsLanded } from "../src/work-record-landed.js";
import { landedPushOf, pushedHeadEvents, pushTarget } from "../src/work-record-pushed.js";
import type { WorkPushedHead } from "../src/work-record.js";
import { at, haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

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
      dropped: [],
      landed: { ...second, revision: record.revision },
      // Every commit the landing cleared, each once, the one it named among them.
      cleared: [first.commit, second.commit],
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

describe("which pushed heads a record keeps and names (ADR-0789)", () => {
  it("keeps the newest 8, a head pushed again at its latest push", () => {
    const { room, work } = given();
    const nine = ["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((name) => head(name));
    for (const one of nine) pushed(room, work, [one]);
    expect(room.ledger.pushed.get(work)?.heads).toEqual(nine.slice(1));
    // The branch went back to an earlier head: that head is now the newest.
    expect(pushed(room, work, [nine[3]!, nine[3]!])).toHaveLength(1);
    expect(room.ledger.pushed.get(work)?.heads.at(-1)).toEqual(nine[3]);
    expect(pushed(room, work, [nine[3]!])).toEqual([]);
    // One turn pushed 6, then 7, then 6 again: 6 is the newest.
    pushed(room, work, [nine[5]!, nine[6]!, nine[5]!]);
    expect(room.ledger.pushed.get(work)?.heads.slice(-2)).toEqual([nine[6], nine[5]]);
  });

  it("makes the head pushed last the newest when a turn pushes the newest heads in another order", () => {
    const { room, work } = given();
    const [a, b] = [head("a", "juno/one"), head("b", "juno/two")];
    pushed(room, work, [a, b]);
    expect(pushed(room, work, [b, a])).toHaveLength(2);
    expect(room.ledger.pushed.get(work)?.heads).toEqual([b, a]);
    // At the bound too: 8 and 7 pushed again in that order keep 7, so its landing still calls.
    const eight = ["1", "2", "3", "4", "5", "6", "7", "8"].map((name) =>
      head(name, `juno/${name}`),
    );
    const full = given();
    for (const one of eight) pushed(full.room, full.work, [one]);
    pushed(full.room, full.work, [eight[7]!, eight[6]!]);
    for (const name of ["c", "d", "e", "f", "9", "x", "y"])
      pushed(full.room, full.work, [head(name, `juno/${name}`)]);
    full.room.apply(resultsLanded(full.room.ledger, new Set([eight[6]!.commit]), { now: at }));
    expect(landedPushOf(full.room.ledger, full.room.record(full.work))).toEqual(eight[6]);
  });

  it("keeps 8 different heads when a turn pushes a kept head again, so an older one still lands", () => {
    const { room, work } = given();
    const eight = ["1", "2", "3", "4", "5", "6", "7", "8"].map((name) =>
      head(name, `juno/${name}`),
    );
    for (const one of eight) pushed(room, work, [one]);
    pushed(room, work, [eight[3]!]);
    pushed(room, work, [head("x", "juno/x")]);
    const heads = room.ledger.pushed.get(work)?.heads ?? [];
    expect(heads).toHaveLength(8);
    expect(new Set(heads.map(({ commit }) => commit)).size).toBe(8);
    room.apply(resultsLanded(room.ledger, new Set([eight[1]!.commit]), { now: at }));
    expect(landedPushOf(room.ledger, room.record(work))).toEqual(eight[1]);
  });

  it("names the newest head when several landed, and keeps that call through a later push", () => {
    const { room, work } = given();
    const [older, newer] = [head("a"), head("b")];
    pushed(room, work, [older, newer]);
    // Merging `newer` puts `older`, its ancestor, on the default branch too.
    room.apply(resultsLanded(room.ledger, new Set([older.commit, newer.commit]), { now: at }));
    expect(landedPushOf(room.ledger, room.record(work))).toEqual(newer);
    pushed(room, work, [head("c")]);
    expect(landedPushOf(room.ledger, room.record(work))).toEqual(newer);
  });

  it("keeps one commit under each ref it was pushed to", () => {
    const { room, work } = given();
    const [a, b, elsewhere] = [head("a"), head("b"), head("a", "juno/copy")];
    for (const one of [a, b, elsewhere]) pushed(room, work, [one]);
    expect(room.ledger.pushed.get(work)?.heads).toEqual([a, b, elsewhere]);
    // One turn that pushed them all keeps them all too.
    const once = given();
    expect(pushed(once.room, once.work, [a, b, elsewhere])).toHaveLength(3);
    expect(once.room.ledger.pushed.get(once.work)?.heads).toEqual([a, b, elsewhere]);
  });

  it("never keeps the commit whose landing called again, so that landing calls once (ADR-0795)", () => {
    const { room, work } = given();
    const [landed, copy] = [head("a"), head("a", "juno/copy")];
    pushed(room, work, [landed]);
    room.apply(resultsLanded(room.ledger, new Set([landed.commit]), { now: at }));
    const called = room.record(work).revision;
    // A claim whose release did not run is read again, and the same commit went to another ref.
    expect(pushed(room, work, [landed, copy])).toEqual([]);
    expect(resultsLanded(room.ledger, new Set([landed.commit]), { now: at }).events).toEqual([]);
    expect(room.record(work).revision).toBe(called);
    // A new head after it is kept and lands as before.
    expect(pushed(room, work, [landed, head("b")])).toHaveLength(1);
    expect(room.ledger.pushed.get(work)?.heads).toEqual([head("b")]);
  });

  it("calls once for a landing whose claim, with two heads, is read again (ADR-0795)", () => {
    const { room, work } = given();
    const [a, b] = [head("a"), head("b")];
    // One turn pushed a, then b on the same branch; its end kept both, and the release did not run.
    expect(pushed(room, work, [a, b])).toHaveLength(2);
    // The pull request merged: main holds both commits. The look names b and calls once.
    const main = new Set([a.commit, b.commit]);
    room.apply(resultsLanded(room.ledger, main, { now: at }));
    const called = room.record(work).revision;
    // The next end reads the same claim again: a, an earlier head of that landing, is not kept.
    expect(pushed(room, work, [a, b])).toEqual([]);
    expect(resultsLanded(room.ledger, main, { now: at }).events).toEqual([]);
    expect(room.record(work).revision).toBe(called);
  });

  it("calls once for a landing whose claim of more than 8 heads is read again (ADR-0795)", () => {
    const { room, work } = given();
    const ten = "0123456789".split("").map((name) => head(name));
    // One turn pushed ten heads on one branch; its end kept the newest 8, and the release did not run.
    expect(pushed(room, work, ten)).toEqual(
      ten.slice(2).map(({ commit, ref }) => ({
        type: "plan.work.pushed",
        payload: { itemId: work, commit, ref, landedRevision: null },
      })),
    );
    // Read again before the landing, the claim adds nothing.
    expect(pushed(room, work, ten)).toEqual([]);
    const main = new Set(ten.map(({ commit }) => commit));
    room.apply(resultsLanded(room.ledger, main, { now: at }));
    const called = room.record(work).revision;
    // Read again after it, the claim keeps neither its newest 8 nor the 2 before them.
    expect(pushed(room, work, ten)).toEqual([]);
    expect(resultsLanded(room.ledger, main, { now: at }).events).toEqual([]);
    expect(room.record(work).revision).toBe(called);
  });

  it("clears the heads the bound dropped with the landing, so an earlier turn's claim calls once", () => {
    const { room, work } = given();
    const ten = "0123456789".split("").map((name) => head(name));
    // Two turns pushed six and then four heads; the record keeps 2 to 9 and remembers 0 and 1.
    pushed(room, work, ten.slice(0, 6));
    pushed(room, work, ten.slice(6));
    expect(room.ledger.pushed.get(work)).toMatchObject({
      heads: ten.slice(2),
      dropped: [ten[0]!.commit, ten[1]!.commit],
    });
    const main = new Set(ten.map(({ commit }) => commit));
    room.apply(resultsLanded(room.ledger, main, { now: at }));
    const called = room.record(work).revision;
    expect(room.ledger.pushed.get(work)).toMatchObject({
      dropped: [],
      cleared: ten.map(({ commit }) => commit),
    });
    // The first turn's claim, read again, names 0 and 1 too: neither is kept.
    expect(pushed(room, work, ten.slice(0, 6))).toEqual([]);
    expect(resultsLanded(room.ledger, main, { now: at }).events).toEqual([]);
    expect(room.record(work).revision).toBe(called);
  });

  it("keeps a dropped head pushed again, and remembers each dropped commit once", () => {
    const { room, work } = given();
    const nine = "123456789".split("").map((name) => head(name));
    for (const one of nine) pushed(room, work, [one]);
    expect(room.ledger.pushed.get(work)?.dropped).toEqual([nine[0]!.commit]);
    // The branch went back to the dropped head: it is kept as the newest and no longer dropped.
    expect(pushed(room, work, [nine[0]!])).toHaveLength(1);
    expect(room.ledger.pushed.get(work)).toMatchObject({
      heads: [...nine.slice(2), nine[0]],
      dropped: [nine[1]!.commit],
    });
    // Dropped again by later pushes, it is remembered once, at its last place.
    for (const name of ["a", "b", "c", "d", "e", "f", "g", "h"]) pushed(room, work, [head(name)]);
    const dropped = room.ledger.pushed.get(work)?.dropped ?? [];
    expect(dropped).toEqual([...nine.slice(1), nine[0]!].map(({ commit }) => commit));
  });

  it("remembers the newest 32 dropped commits before a landing, and no more", () => {
    const { room, work } = given();
    const many = Array.from({ length: 41 }, (_, index) => ({
      commit: index.toString(16).padStart(40, "0"),
      ref: "refs/heads/juno/work",
    }));
    for (const one of many) pushed(room, work, [one]);
    // 41 pushes keep 8 and drop 33, of which the newest 32 are remembered.
    expect(room.ledger.pushed.get(work)?.dropped).toEqual(
      many.slice(1, 33).map(({ commit }) => commit),
    );
    const main = new Set(many.map(({ commit }) => commit));
    room.apply(resultsLanded(room.ledger, main, { now: at }));
    // The landing remembers the newest 32 of all it cleared: the first 9 are forgotten.
    expect(room.ledger.pushed.get(work)?.cleared).toEqual(
      many.slice(9).map(({ commit }) => commit),
    );
    expect(pushed(room, work, [many[8]!])).toHaveLength(1);
    expect(pushed(room, work, [many[9]!])).toEqual([]);
  });

  it("remembers the commits of the last landings, each once, and no more", () => {
    const { room, work } = given();
    const letters = "abcdefghijklmnopqrstuvwxyz0123456789".split("");
    const heads = letters.map((letter) => head(letter));
    // Pull requests of up to eight heads land in turn: thirty-six commits, cleared newest last.
    for (let landing = 0; landing < 5; landing += 1) {
      const batch = heads.slice(landing * 8, landing * 8 + 8);
      pushed(room, work, batch);
      const main = new Set(batch.map(({ commit }) => commit));
      room.apply(resultsLanded(room.ledger, main, { now: at }));
    }
    const cleared = room.ledger.pushed.get(work)?.cleared ?? [];
    expect(cleared).toEqual(heads.slice(-32).map(({ commit }) => commit));
    // The oldest dropped out, so a claim that names it again keeps it; a newer one is not kept.
    expect(pushed(room, work, [heads[0]!])).toHaveLength(1);
    expect(pushed(room, work, [heads.at(-1)!])).toEqual([]);
  });

  it("keeps nothing with a review that a review of a review is for", () => {
    const { room, work } = given();
    const first = room.review(juno, orin, work, work);
    const second = room.review(orin, haru, first, first);
    expect(pushTarget(room.ledger, second, orin)).toBeNull();
  });

  it("calls nobody for a closed record whose worker still holds it", () => {
    const room = new Room();
    const work = room.owner(juno);
    pushed(room, work, [head("a")]);
    expect(room.done(juno, work).ok).toBe(true);
    expect(room.record(work)).toMatchObject({ state: "done", with: { agentId: juno.agentId } });
    expect(resultsLanded(room.ledger, new Set([head("a").commit]), { now: at }).events).toEqual([]);
  });
});
