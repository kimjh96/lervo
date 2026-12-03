import { describe, expect, it } from "vitest";

import {
  MAXIMUM_UNBACKED_NAMES,
  namedBacked,
  namedNobody,
  unbackedParties,
  turnNames,
  withHeldEnd,
  withTurnNames,
} from "../src/work-record-names.js";
import { refuseWork } from "../src/work-record-draft.js";
import { dropWork } from "../src/work-record-moves.js";
import { foldWorkLedger, MAXIMUM_REACHED, partyKey } from "../src/work-record.js";
import { agent, haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

const turn = { itemId: null, providerSessionDigest: null };
/** The names an end leaves unbacked; an empty list only ends what the turn reached. */
const unbackedIn = (events: readonly { type: string; payload: object }[]): string[] =>
  events.flatMap((event) =>
    event.type === "plan.work.unbacked" ? (event.payload as { named: string[] }).named : [],
  );

describe("a name in a turn's last words (ADR-0700, decided 2026-12-02)", () => {
  it("is noted when no change of the sender's turn reached the named agent", () => {
    const room = new Room();
    const events = namedNobody(room.ledger, { agent: juno, named: ["agt_orin"], ...turn });
    expect(events).toEqual([
      {
        type: "plan.work.unbacked",
        payload: {
          agentId: "agt_juno",
          workspaceId: "wsp_room",
          named: ["agt_orin"],
          ...turn,
        },
      },
    ]);
    expect(foldWorkLedger(events, room.ledger).unbacked.get(partyKey(juno))).toEqual(["agt_orin"]);
  });

  it("is backed by work the sender's turn gave the other, while it is open (Bora, #1003)", () => {
    const room = new Room();
    const root = room.owner(juno);
    const work = room.given(juno, orin, root);
    const asked = (named: string, by = juno) =>
      unbackedIn(namedNobody(room.ledger, { agent: by, named: [named], ...turn }));
    // Juno's turn gave Orin work; Orin's turn changed nothing, so its name of Juno calls nobody.
    expect(asked("agt_orin")).toEqual([]);
    expect(asked("agt_juno", orin)).toEqual(["agt_juno"]);
    // Nothing reached Yuna, and Juno itself is never named.
    expect(asked("agt_yuna")).toEqual(["agt_yuna"]);
    expect(asked("agt_juno")).toEqual([]);
    // Work dropped in the same turn calls nobody the turn names.
    room.drop(juno, work);
    expect(asked("agt_orin")).toEqual(["agt_orin"]);
  });

  it("is backed by a record the turn asked of, answered to, or handed to the other", () => {
    const room = new Room();
    const asked = (by: typeof juno, named: string) =>
      unbackedIn(namedNobody(room.ledger, { agent: by, named: [named], ...turn }));
    const root = room.owner(yuna);
    const above = room.given(yuna, haru, root);
    const work = room.given(haru, juno, above);
    // Juno asks Yuna, who stands above its requester, on the same record.
    expect(room.ask(juno, work, yuna).ok).toBe(true);
    expect(asked(juno, "agt_yuna")).toEqual([]);
    // Yuna's answer goes to Juno with Yuna's last words.
    expect(room.send(yuna, work).ok).toBe(true);
    expect(asked(yuna, "agt_juno")).toEqual([]);
    // Juno hands the work to Orin, who gets Juno's last words with it.
    expect(room.hand(juno, work, orin).ok).toBe(true);
    expect(asked(juno, "agt_orin")).toEqual([]);
    // Nobody outside the record is reached.
    expect(asked(orin, "agt_mira")).toEqual(["agt_mira"]);
  });

  it("is the sender's in its own conversation only", () => {
    const room = new Room();
    const root = room.owner(juno);
    room.given(juno, orin, root);
    const elsewhere = agent("juno", "wsp_other");
    expect(
      namedNobody(room.ledger, { agent: elsewhere, named: ["agt_orin"], ...turn }),
    ).toHaveLength(1);
  });

  it("is cleared by the sender's next turn that names nobody, and keeps nothing otherwise", () => {
    const room = new Room();
    room.apply({
      ok: true,
      itemId: "",
      events: namedNobody(room.ledger, { agent: yuna, named: ["agt_orin"], ...turn }),
    });
    const cleared = namedNobody(room.ledger, { agent: yuna, named: [], ...turn });
    expect(cleared).toEqual([
      {
        type: "plan.work.unbacked",
        payload: { agentId: "agt_yuna", workspaceId: "wsp_room", named: [], ...turn },
      },
    ]);
    expect(foldWorkLedger(cleared, room.ledger).unbacked.has(partyKey(yuna))).toBe(false);
    expect(namedNobody(room.ledger, { agent: juno, named: [], ...turn })).toEqual([]);
  });

  it("keeps a bounded number of names", () => {
    const room = new Room();
    const named = Array.from({ length: 40 }, (_, n) => `agt_n${n}`);
    const [event] = namedNobody(room.ledger, { agent: juno, named, ...turn });
    expect(event?.type === "plan.work.unbacked" && event.payload.named).toHaveLength(
      MAXIMUM_UNBACKED_NAMES,
    );
  });

  it("is judged on the records as the move it rides leaves them", () => {
    const room = new Room();
    const root = room.owner(juno);
    const work = room.given(juno, orin, root);
    const input = { agent: juno, named: ["agt_orin"], ...turn };
    const dropped = dropWork(room.ledger, { itemId: work, by: juno, aside: false });
    const move = withTurnNames(dropped, room.ledger, input);
    expect(move.ok && move.events.map(({ type }) => type).at(-1)).toBe("plan.work.unbacked");
    // The same words while the work is open are backed by it; the end clears what it reached.
    const kept = withTurnNames({ ok: true, itemId: root, events: [] }, room.ledger, input);
    expect(kept.ok && kept.events.map(({ type }) => type)).toEqual([
      "plan.work.backed",
      "plan.work.unbacked",
    ]);
    expect(kept.ok && unbackedIn(kept.events)).toEqual([]);
  });

  it("adds nothing to a refused move", () => {
    const room = new Room();
    const refused = refuseWork("work_unknown", null);
    expect(withTurnNames(refused, room.ledger, { agent: juno, named: ["agt_orin"], ...turn })).toBe(
      refused,
    );
  });

  it("is dropped with the party when its conversation is removed or its agent retires", () => {
    const room = new Room();
    room.apply({
      ok: true,
      itemId: "",
      events: namedNobody(room.ledger, { agent: juno, named: ["agt_orin"], ...turn }),
    });
    room.gone(juno, yuna);
    expect(room.ledger.unbacked.has(partyKey(juno))).toBe(false);
  });
});

describe("a name a record backs (rule_5a63f674: mentions show handoffs)", () => {
  it("lists only the backed name of a turn, with the record that backs it", () => {
    const room = new Room();
    const root = room.owner(juno);
    const work = room.given(juno, orin, root);
    // "@Orin, please write the store. @Yuna, FYI." Juno gave Orin work; nothing links Yuna.
    const move = withTurnNames({ ok: true, itemId: root, events: [] }, room.ledger, {
      agent: juno,
      named: ["agt_orin", "agt_yuna"],
      itemId: root,
      providerSessionDigest: null,
    });
    expect(move.ok && move.events).toEqual([
      {
        type: "plan.work.backed",
        payload: {
          agentId: "agt_juno",
          workspaceId: "wsp_room",
          backed: [{ agentId: "agt_orin", itemId: work }],
          itemId: root,
          providerSessionDigest: null,
        },
      },
      {
        type: "plan.work.unbacked",
        payload: {
          agentId: "agt_juno",
          workspaceId: "wsp_room",
          named: ["agt_yuna"],
          itemId: root,
          providerSessionDigest: null,
        },
      },
    ]);
  });

  it("names the record of the turn's newest change that reached the agent", () => {
    const room = new Room();
    const root = room.owner(juno);
    const first = room.given(juno, orin, root);
    room.given(juno, orin, root);
    // Orin asks Juno on the first record; Juno's answer is its newest change that reached Orin.
    expect(room.ask(orin, first, juno).ok).toBe(true);
    expect(room.send(juno, first).ok).toBe(true);
    expect(namedBacked(room.ledger, { agent: juno, named: ["agt_orin"], ...turn })).toEqual([
      {
        type: "plan.work.backed",
        payload: {
          agentId: "agt_juno",
          workspaceId: "wsp_room",
          backed: [{ agentId: "agt_orin", itemId: first }],
          ...turn,
        },
      },
    ]);
  });

  it("writes nothing when no name is backed, and never lists the sender itself", () => {
    const room = new Room();
    const root = room.owner(juno);
    room.given(juno, orin, root);
    expect(namedBacked(room.ledger, { agent: juno, named: ["agt_yuna"], ...turn })).toEqual([]);
    expect(namedBacked(room.ledger, { agent: juno, named: ["agt_juno"], ...turn })).toEqual([]);
  });

  it("is not backed by a record the turn closed, which calls nobody it names (Bora, #1003)", () => {
    const room = new Room();
    const root = room.owner(haru);
    const work = room.given(haru, orin, root);
    room.done(orin, work);
    // Haru's `done` on the owner's work closes Orin's result and calls only above Haru.
    room.done(haru, root);
    expect(room.record(work).state).toBe("done");
    const move = withTurnNames({ ok: true, itemId: root, events: [] }, room.ledger, {
      agent: haru,
      named: ["agt_orin"],
      ...turn,
    });
    expect(move.ok && move.events.map(({ type }) => type)).toEqual(["plan.work.unbacked"]);
  });
});

describe("a name a work change of the turn reached (pli_98605844)", () => {
  const [noel, bora] = [agent("noel"), agent("bora")];
  const ended = (room: Room, by: typeof noel, named: string[], itemId: string | null = null) =>
    room.apply(
      withTurnNames({ ok: true, itemId: itemId ?? "", events: [] }, room.ledger, {
        agent: by,
        named,
        itemId,
        providerSessionDigest: null,
      }),
    );

  it("backs the agent handed work, never the requester above it (Noel, 13:31Z)", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, noel, root);
    // "@Bora: re-review. @Yuna: decide after Bora passes." Noel's turn handed Bora a review only.
    const review = room.review(noel, bora, work, work);
    const move = ended(room, noel, ["agt_bora", "agt_yuna"], work);
    expect(move.ok && move.events).toEqual([
      {
        type: "plan.work.backed",
        payload: {
          agentId: "agt_noel",
          workspaceId: "wsp_room",
          backed: [{ agentId: "agt_bora", itemId: review }],
          itemId: work,
          providerSessionDigest: null,
        },
      },
      {
        type: "plan.work.unbacked",
        payload: {
          agentId: "agt_noel",
          workspaceId: "wsp_room",
          named: ["agt_yuna"],
          itemId: work,
          providerSessionDigest: null,
        },
      },
    ]);
  });

  it("is not backed by a record that only links the two, or by a change of an earlier turn", () => {
    const room = new Room();
    const root = room.owner(juno);
    room.given(juno, orin, root);
    // Orin was given work, but Orin's turn changed nothing that reached Juno.
    expect(namedNobody(room.ledger, { agent: orin, named: ["agt_juno"], ...turn })).toHaveLength(1);
    // Juno's turn that gave the work ends naming nobody; what it reached is cleared with it.
    const first = ended(room, juno, []);
    expect(first.ok && first.events.map(({ type }) => type)).toEqual(["plan.work.unbacked"]);
    expect(room.ledger.reached.has(partyKey(juno))).toBe(false);
    const next = ended(room, juno, ["agt_orin"]);
    expect(next.ok && next.events.map(({ type }) => type)).toEqual(["plan.work.unbacked"]);
  });

  it("is backed by a question asked of it, an answer returned to it, or a result given to it", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const above = room.given(yuna, haru, root);
    ended(room, yuna, ["agt_haru"]);
    const work = room.given(haru, juno, above);
    ended(room, haru, ["agt_juno"]);
    const backedIn = (by: typeof juno, named: string) => {
      const move = ended(room, by, [named]);
      return move.ok ? move.events.map(({ type }) => type) : [];
    };
    expect(room.ask(juno, work, yuna).ok).toBe(true);
    expect(backedIn(juno, "agt_yuna")).toEqual(["plan.work.backed", "plan.work.unbacked"]);
    expect(room.send(yuna, work).ok).toBe(true);
    expect(backedIn(yuna, "agt_juno")).toEqual(["plan.work.backed", "plan.work.unbacked"]);
    expect(room.done(juno, work).ok).toBe(true);
    expect(backedIn(juno, "agt_haru")).toEqual(["plan.work.backed", "plan.work.unbacked"]);
    // Haru takes Juno's result in its own result for Yuna: that reaches Yuna, and closes Juno's.
    expect(room.done(haru, above).ok).toBe(true);
    expect(backedIn(haru, "agt_juno")).toEqual(["plan.work.unbacked"]);
  });
});

describe("what a turn reached (pli_98605844)", () => {
  it("is dropped with the party when its conversation is removed or its agent retires", () => {
    const room = new Room();
    const root = room.owner(juno);
    room.given(juno, orin, root);
    expect(unbackedParties(room.ledger)).toEqual([juno]);
    room.gone(juno, yuna);
    expect(room.ledger.reached.has(partyKey(juno))).toBe(false);
  });
});

describe("what a turn reached, judged on its start (Bora, #1023)", () => {
  it("backs nothing that was written before the turn started, as history no end cleared", () => {
    const room = new Room();
    const root = room.owner(juno);
    const work = room.given(juno, orin, root);
    const named = (since: string | null) =>
      namedBacked(room.ledger, { agent: juno, named: ["agt_orin"], ...turn, since });
    // The work was given at the fixture's time; a turn that started later did not give it.
    expect(named("2026-12-02T11:00:00.000Z")).toEqual([]);
    expect(named(null)).toHaveLength(1);
    expect(named("2026-12-02T10:00:00.000Z")).toEqual([
      {
        type: "plan.work.backed",
        payload: {
          agentId: "agt_juno",
          workspaceId: "wsp_room",
          backed: [{ agentId: "agt_orin", itemId: work }],
          ...turn,
        },
      },
    ]);
  });

  it("falls back to an older record that still reaches the agent", () => {
    const room = new Room();
    const root = room.owner(juno);
    const first = room.given(juno, orin, root);
    const second = room.given(juno, orin, root);
    room.drop(juno, second);
    expect(namedBacked(room.ledger, { agent: juno, named: ["agt_orin"], ...turn })).toEqual([
      {
        type: "plan.work.backed",
        payload: {
          agentId: "agt_juno",
          workspaceId: "wsp_room",
          backed: [{ agentId: "agt_orin", itemId: first }],
          ...turn,
        },
      },
    ]);
  });

  it("keeps a bounded number of changes", () => {
    const room = new Room();
    const root = room.owner(juno);
    for (let n = 0; n < MAXIMUM_REACHED + 4; n += 1) room.given(juno, orin, root);
    expect(room.ledger.reached.get(partyKey(juno))).toHaveLength(MAXIMUM_REACHED);
  });
});

describe("a held end judged after its names (pli_5258517c)", () => {
  it("takes the agent its own move calls out of the kept names, and clears what it reached", () => {
    const room = new Room();
    const root = room.owner(juno);
    room.apply({
      ok: true,
      itemId: "",
      events: namedNobody(room.ledger, { agent: juno, named: ["agt_yuna", "agt_orin"], ...turn }),
    });
    const move = withHeldEnd(room.assign(juno, orin, root), room.ledger, { agent: juno, ...turn });
    expect(move.ok && move.events.at(-1)).toEqual({
      type: "plan.work.unbacked",
      payload: { agentId: "agt_juno", workspaceId: "wsp_room", named: ["agt_yuna"], ...turn },
    });
    expect(
      foldWorkLedger(move.ok ? move.events : [], room.ledger).reached.has(partyKey(juno)),
    ).toBe(false);
  });

  it("backs a kept name that a change made while it waited reached (pli_9b55c606)", () => {
    const room = new Room();
    const root = room.owner(juno);
    room.apply({
      ok: true,
      itemId: "",
      events: namedNobody(room.ledger, { agent: juno, named: ["agt_yuna", "agt_orin"], ...turn }),
    });
    const given = room.assign(juno, orin, root);
    const move = withHeldEnd(given, room.ledger, { agent: juno, ...turn });
    const itemId = given.ok ? given.itemId : "";
    expect(move.ok && move.events.find(({ type }) => type === "plan.work.backed")).toEqual({
      type: "plan.work.backed",
      payload: {
        agentId: "agt_juno",
        workspaceId: "wsp_room",
        backed: [{ agentId: "agt_orin", itemId }],
        ...turn,
      },
    });
    expect(turnNames(move.ok ? move.events : [])).toEqual([{ agentId: "agt_orin", itemId }]);
  });

  it("backs no kept name when the end's own names were not saved (Bora, #1038)", () => {
    const room = new Room();
    const root = room.owner(juno);
    room.apply({
      ok: true,
      itemId: "",
      events: namedNobody(room.ledger, { agent: juno, named: ["agt_orin"], ...turn }),
    });
    const move = withHeldEnd(
      room.assign(juno, orin, root),
      room.ledger,
      { agent: juno, ...turn },
      false,
    );
    expect(move.ok && move.events.map(({ type }) => type)).not.toContain("plan.work.backed");
  });

  it("adds nothing when its move called nobody", () => {
    const room = new Room();
    const move = { ok: true as const, itemId: "", events: [] };
    expect(withHeldEnd(move, room.ledger, { agent: juno, ...turn })).toBe(move);
  });
});
