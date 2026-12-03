import { describe, expect, it } from "vitest";

import {
  MAXIMUM_UNBACKED_NAMES,
  namedBacked,
  namedNobody,
  withTurnNames,
} from "../src/work-record-names.js";
import { refuseWork } from "../src/work-record-draft.js";
import { askWork, dropWork, finishWork } from "../src/work-record-moves.js";
import { foldWorkLedger, partyKey } from "../src/work-record.js";
import { agent, haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

/** What the events say of the turn, and what a turn end is given. */
const said = { itemId: null, providerSessionDigest: null };
const turn = { ...said, since: null };

describe("a name in a turn's last words (ADR-0700, decided 2026-12-02)", () => {
  it("is noted when no open record links the sender and the named agent", () => {
    const room = new Room();
    const events = namedNobody(room.ledger, { agent: juno, named: ["agt_orin"], ...turn });
    expect(events).toEqual([
      {
        type: "plan.work.unbacked",
        payload: {
          agentId: "agt_juno",
          workspaceId: "wsp_room",
          named: ["agt_orin"],
          ...said,
        },
      },
    ]);
    expect(foldWorkLedger(events, room.ledger).unbacked.get(partyKey(juno))).toEqual(["agt_orin"]);
  });

  it("is backed by a record either asked of the other or asked by it, while it is open", () => {
    const room = new Room();
    const root = room.owner(juno);
    const work = room.given(juno, orin, root);
    const asked = (named: string, by = juno) =>
      namedNobody(room.ledger, { agent: by, named: [named], ...turn });
    // Juno asked Orin; Orin works for Juno.
    expect(asked("agt_orin")).toEqual([]);
    expect(asked("agt_juno", orin)).toEqual([]);
    // Nothing links Juno and Yuna, and Juno itself is never named.
    expect(asked("agt_yuna")).toHaveLength(1);
    expect(asked("agt_juno")).toEqual([]);
    room.drop(juno, work);
    expect(asked("agt_orin")).toHaveLength(1);
  });

  it("is backed whenever both are parties of one open record: handed, asked, or answered", () => {
    const room = new Room();
    const asked = (by: typeof juno, named: string) =>
      namedNobody(room.ledger, { agent: by, named: [named], ...turn });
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
    expect(asked(orin, "agt_mira")).toHaveLength(1);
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
        payload: { agentId: "agt_yuna", workspaceId: "wsp_room", named: [], ...said },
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

  it("is judged on the records as the move it rides leaves them, what it closed still open", () => {
    const room = new Room();
    const root = room.owner(juno);
    const work = room.given(juno, orin, root);
    const input = { agent: juno, named: ["agt_orin"], ...turn };
    // The turn's end drops Orin's work: that is the hand-over the name goes with (Bora, #1003).
    const dropped = dropWork(room.ledger, { itemId: work, by: juno, aside: false });
    const move = withTurnNames(dropped, room.ledger, input);
    const names = (move.ok ? move.events : []).filter(({ type }) => type !== "plan.work.changed");
    expect(names.map(({ type }) => type)).toEqual(["plan.work.backed"]);
    // The same words while the work is open are backed by it.
    const kept = withTurnNames({ ok: true, itemId: root, events: [] }, room.ledger, input);
    expect(kept.ok && kept.events.map(({ type }) => type)).toEqual(["plan.work.backed"]);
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
      since: null,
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

  it("names the record that changed last when several link the two", () => {
    const room = new Room();
    const root = room.owner(juno);
    const first = room.given(juno, orin, root);
    room.given(juno, orin, root);
    // Orin asks Juno on the first record later: that is the newest hand-over between them.
    const asked = askWork(room.ledger, { itemId: first, by: orin, to: juno });
    room.ledger = foldWorkLedger(
      (asked.ok ? asked.events : []).map((event) =>
        event.type === "plan.work.changed"
          ? { ...event, payload: { ...event.payload, occurredAt: "2026-12-02T11:00:00.000Z" } }
          : event,
      ),
      room.ledger,
    );
    expect(namedBacked(room.ledger, { agent: juno, named: ["agt_orin"], ...turn })).toEqual([
      {
        type: "plan.work.backed",
        payload: {
          agentId: "agt_juno",
          workspaceId: "wsp_room",
          backed: [{ agentId: "agt_orin", itemId: first }],
          ...said,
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

  it("is backed by a record the turn closed: a lead's done closes the result under it (Bora, #1003)", () => {
    const room = new Room();
    const root = room.owner(haru);
    const work = room.given(haru, orin, root);
    room.done(orin, work);
    // Haru's turn starts at 10:30; at 11:00 its `done` on the owner's work closes Orin's result.
    const done = finishWork(room.ledger, {
      itemId: root,
      by: haru,
      turnItemId: root,
      result: { commit: null, branch: null, verdict: null, messageDigest: null },
      now: "2026-12-02T11:00:00.000Z",
    });
    room.ledger = foldWorkLedger(
      (done.ok ? done.events : []).map((event) =>
        event.type === "plan.work.changed"
          ? { ...event, payload: { ...event.payload, occurredAt: "2026-12-02T11:00:00.000Z" } }
          : event,
      ),
      room.ledger,
    );
    expect(room.record(work).state).toBe("done");
    const said = (since: string | null) => {
      const input = { agent: haru, named: ["agt_orin"], itemId: root, providerSessionDigest: null };
      const move = withTurnNames({ ok: true, itemId: root, events: [] }, room.ledger, {
        ...input,
        since,
      });
      return move.ok ? move.events.map(({ type }) => type) : [];
    };
    expect(said("2026-12-02T10:30:00.000Z")).toEqual(["plan.work.backed"]);
    // A record that ended before the turn started, or a turn whose start is unknown, backs nothing.
    expect(said("2026-12-02T11:30:00.000Z")).toEqual(["plan.work.unbacked"]);
    expect(said(null)).toEqual(["plan.work.unbacked"]);
  });
});
