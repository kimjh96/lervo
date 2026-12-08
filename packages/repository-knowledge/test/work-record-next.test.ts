import { describe, expect, it } from "vitest";

import { returnWork } from "../src/work-record-answers.js";
import { lervoAsks } from "../src/work-record-lervo.js";
import { assignWork, finishWork } from "../src/work-record-moves.js";
import {
  bringsBack,
  MAXIMUM_NEXT_STEPS,
  nameNext,
  namedNextSince,
  shownNextSteps,
  unreachedNextSteps,
  withNextSteps,
} from "../src/work-record-next.js";
import { foldWorkLedger, LERVO, OWNER } from "../src/work-record.js";
import { haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

const session = `sha256:${"a".repeat(64)}`;
const named = (next: string[], agent = juno) => ({
  agent,
  next,
  itemId: null,
  providerSessionDigest: session,
});
/** The ledger after the events, each written at `at` as the store writes it. */
const written = (room: Room, events: readonly object[], at: string) =>
  foldWorkLedger(
    events.map((event) => {
      const { type, payload } = event as { type: string; payload: object };
      return { type, payload: { ...payload, occurredAt: at } };
    }) as never,
    room.ledger,
  );

describe("next steps named as records (pli_a0cabb24)", () => {
  it("shows each step with who gave it, who holds it, and its title, and drops an unknown one", () => {
    const room = new Room();
    const own = room.owner(juno);
    const given = room.given(juno, orin, own);
    const unknown = `pli_${"c".repeat(24)}`;
    expect(shownNextSteps(room.ledger, [given, unknown, own])).toEqual([
      {
        itemId: given,
        requester: juno,
        holder: orin,
        title: room.ledger.records.get(given)!.title,
      },
      // The owner gave it, who is no agent.
      {
        itemId: own,
        requester: OWNER,
        holder: juno,
        title: room.ledger.records.get(own)!.title,
      },
    ]);
  });

  it("names Lervo as Lervo, whether it gave the work or holds its result (pli_ea026e37)", () => {
    const room = new Room();
    const asked = room.newId();
    room.apply(
      lervoAsks(room.ledger, {
        itemId: asked,
        to: orin,
        title: "Fix the way out that let memory grow",
        doneWhen: "The next week does not grow",
        now: "2026-12-06T10:00:00.000Z",
        since: "2026-12-06T00:00:00.000Z",
      }),
    );
    expect(shownNextSteps(room.ledger, [asked])).toMatchObject([
      { itemId: asked, requester: LERVO, holder: orin },
    ]);
    room.apply(
      finishWork(room.ledger, {
        itemId: asked,
        by: orin,
        turnItemId: asked,
        result: { commit: null, branch: null, verdict: null, messageDigest: null },
        now: "2026-12-06T11:00:00.000Z",
      }),
    );
    // The result waits for Lervo's check: Lervo holds it, not the owner.
    expect(shownNextSteps(room.ledger, [asked])).toMatchObject([
      { itemId: asked, requester: LERVO, holder: LERVO },
    ]);
  });

  it("takes work the agent holds and work whose result comes back to it, and nothing else", () => {
    const room = new Room();
    const own = room.owner(juno);
    const given = room.given(juno, orin, own);
    const others = room.owner(yuna);
    expect(bringsBack(room.ledger, own, juno)).toBe(true);
    // Orin holds it, and its result comes back to Juno, who asked for it.
    expect(bringsBack(room.ledger, given, juno)).toBe(true);
    expect(bringsBack(room.ledger, given, orin)).toBe(true);
    expect(bringsBack(room.ledger, others, juno)).toBe(false);
    expect(nameNext(room.ledger, named([own, given]))).toMatchObject({
      ok: true,
      events: [{ type: "plan.work.next", payload: { next: [own, given], agentId: "agt_juno" } }],
    });
    expect(nameNext(room.ledger, named([own, others]))).toMatchObject({
      ok: false,
      code: "work_next_not_yours",
      itemId: others,
    });
    expect(nameNext(room.ledger, named([`pli_${"f".repeat(24)}`]))).toMatchObject({
      ok: false,
      code: "work_unknown",
    });
    // Work that ended brings nobody back.
    room.drop(juno, given);
    expect(nameNext(room.ledger, named([given]))).toMatchObject({ code: "work_next_not_yours" });
    // The same record named twice is one step.
    expect(
      nameNext(room.ledger, named(Array.from({ length: MAXIMUM_NEXT_STEPS + 1 }, () => own))),
    ).toMatchObject({ ok: true });
    // More distinct steps than one naming holds say so, never that a step is not the agent's.
    const many = Array.from({ length: MAXIMUM_NEXT_STEPS + 1 }, () => room.given(juno, orin, own));
    expect(nameNext(room.ledger, named(many))).toMatchObject({
      ok: false,
      code: "work_next_too_many",
      itemId: null,
    });
  });

  it("records `none` as a named empty list, and says when a session last named its steps", () => {
    const room = new Room();
    const none = nameNext(room.ledger, named([]));
    expect(none).toMatchObject({ ok: true, events: [{ payload: { next: [] } }] });
    const after = written(room, none.ok ? none.events : [], "2026-12-06T06:00:00.000Z");
    expect(after.nextNamed.get(session)).toEqual({ next: [], at: "2026-12-06T06:00:00.000Z" });
    expect(namedNextSince(after, session, "2026-12-06T05:59:00.000Z")).toBe(true);
    // A turn that began after it has named nothing yet.
    expect(namedNextSince(after, session, "2026-12-06T06:01:00.000Z")).toBe(false);
    expect(namedNextSince(after, `sha256:${"b".repeat(64)}`, "2026-12-06T05:00:00.000Z")).toBe(
      false,
    );
  });

  it("names a record the same move creates, and refuses the whole move for a step that is not the agent's", () => {
    const room = new Room();
    const own = room.owner(juno);
    const itemId = room.newId();
    const assign = assignWork(room.ledger, {
      itemId,
      by: juno,
      to: juno,
      title: "Check the install",
      doneWhen: "Checked",
      parentId: null,
      after: [own],
      reviews: null,
      now: "2026-12-06T06:00:00.000Z",
    });
    expect(withNextSteps(assign, room.ledger, named([itemId]))).toMatchObject({
      ok: true,
      events: expect.arrayContaining([
        expect.objectContaining({
          type: "plan.work.next",
          payload: expect.objectContaining({ next: [itemId] }),
        }),
      ]),
    });
    const others = room.owner(yuna);
    expect(withNextSteps(assign, room.ledger, named([others]))).toMatchObject({
      ok: false,
      code: "work_next_not_yours",
    });
  });

  it("counts a wait the agent handed Lervo in the turn, while it holds, as a named step (ADR-0730)", () => {
    const room = new Room();
    const own = room.owner(juno);
    const wait = (ended: null | "met", on: "run" | null = "run") =>
      foldWorkLedger(
        [
          {
            type: "plan.work.waiting",
            payload: {
              itemId: own,
              agentId: "agt_juno",
              workspaceId: "wsp_room",
              since: "2026-12-06T06:00:05.000Z",
              until: "2026-12-06T08:00:05.000Z",
              ended: null,
              revision: 1,
              ...(on === null ? {} : { on }),
            },
          },
          ...(ended === null
            ? []
            : [
                {
                  type: "plan.work.waiting" as const,
                  payload: {
                    itemId: own,
                    agentId: "agt_juno",
                    workspaceId: "wsp_room",
                    since: "2026-12-06T06:00:05.000Z",
                    until: "2026-12-06T08:00:05.000Z",
                    ended,
                    revision: 1,
                    on,
                  },
                },
              ]),
        ] as never,
        room.ledger,
      );
    const since = "2026-12-06T06:00:00.000Z";
    expect(namedNextSince(wait(null), session, since, juno)).toBe(true);
    // Not another agent's turn, not one that began after it, not once it ended, not the core's own.
    expect(namedNextSince(wait(null), session, since, orin)).toBe(false);
    expect(namedNextSince(wait(null), session, "2026-12-06T06:01:00.000Z", juno)).toBe(false);
    expect(namedNextSince(wait("met"), session, since, juno)).toBe(false);
    expect(namedNextSince(wait(null, null), session, since, juno)).toBe(false);
  });

  it("takes work the agent asked a question about, which the answer brings back (pli_eea252a8)", () => {
    const room = new Room();
    const own = room.owner(juno);
    const given = room.given(juno, orin, own);
    room.ask(orin, given, juno);
    // Juno holds it now; Orin still works on it, and the answer comes back to Orin.
    expect(room.record(given).with).toMatchObject({ agentId: "agt_juno" });
    expect(bringsBack(room.ledger, given, orin)).toBe(true);
    // Answered, Orin gives its result; it then waits for Juno, who may close it.
    expect(room.send(juno, given).ok).toBe(true);
    expect(room.done(orin, given).ok).toBe(true);
    expect(room.record(given).result).not.toBeNull();
    expect(bringsBack(room.ledger, given, orin)).toBe(false);
  });

  it("holds a step named by a record another agent holds that the turn left as it was, as at 12:44Z (pli_42fc216b)", () => {
    // Yuna asked Haru for work earlier; Haru holds it, and Yuna gets its result.
    const room = new Room();
    const turn = room.owner(yuna);
    const earlier = room.given(yuna, haru, turn);
    expect(bringsBack(room.ledger, earlier, yuna)).toBe(true);
    // The turn began at 12:44:56Z and named that record at 12:45:00Z, changing nothing of it.
    const since = "2026-12-06T12:44:56.000Z";
    const naming = nameNext(room.ledger, named([earlier], yuna));
    room.ledger = written(room, naming.ok ? naming.events : [], "2026-12-06T12:45:00.288Z");
    expect(namedNextSince(room.ledger, session, since, yuna)).toBe(true);
    expect(unreachedNextSteps(room.ledger, session, since, yuna)).toEqual([
      { itemId: earlier, agentId: "agt_haru" },
    ]);
    // Yuna's own work, named beside it, gives nobody anything and is never listed.
    const own = room.owner(yuna);
    const both = nameNext(room.ledger, named([own, earlier], yuna));
    room.ledger = written(room, both.ok ? both.events : [], "2026-12-06T12:45:10.000Z");
    expect(unreachedNextSteps(room.ledger, session, since, yuna)).toEqual([
      { itemId: earlier, agentId: "agt_haru" },
    ]);
    // A new record given to Haru in the turn, as at 12:46:29Z, backs the step.
    const fresh = assignWork(room.ledger, {
      itemId: room.newId(),
      by: yuna,
      to: haru,
      title: "Close pli_3cbb8943 with #1298's merge commit",
      doneWhen: "Closed, or a reproduced failure named",
      parentId: turn,
      after: [],
      reviews: null,
      now: "2026-12-06T12:46:29.286Z",
    });
    room.apply(fresh);
    expect(unreachedNextSteps(room.ledger, session, since, yuna)).toEqual([]);
  });

  it("lets a step pass when the turn changed the named record so it reached its holder (pli_42fc216b)", () => {
    const room = new Room();
    const earlier = room.given(yuna, haru, room.owner(yuna));
    // Haru asked Yuna a question before the turn; the turn's answer hands the record back to Haru.
    room.ask(haru, earlier, yuna);
    const answer = returnWork(room.ledger, { itemId: earlier, by: yuna, commit: null });
    room.ledger = written(room, answer.ok ? answer.events : [], "2026-12-06T12:45:30.000Z");
    const naming = nameNext(room.ledger, named([earlier], yuna));
    room.ledger = written(room, naming.ok ? naming.events : [], "2026-12-06T12:45:31.000Z");
    expect(room.record(earlier).with).toMatchObject({ agentId: "agt_haru" });
    expect(unreachedNextSteps(room.ledger, session, "2026-12-06T12:44:56.000Z", yuna)).toEqual([]);
    // The same answer, written before the turn began, gave this turn's step nothing.
    expect(unreachedNextSteps(room.ledger, session, "2026-12-06T12:45:30.500Z", yuna)).toEqual([
      { itemId: earlier, agentId: "agt_haru" },
    ]);
  });
});
