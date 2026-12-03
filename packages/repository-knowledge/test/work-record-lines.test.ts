import { describe, expect, it } from "vitest";

import { OWNER } from "../src/work-record.js";
import { workOf } from "../src/work-record-lines.js";
import { agent, haru, juno, Room, yuna } from "./work-record-fixture.js";

describe("what an agent's turn is shown of its work (ADR-0700)", () => {
  it("is the records whose move is its own here, and nothing else", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    room.given(yuna, agent("juno", "wsp_other"), root, "elsewhere");
    const ids = (party: typeof juno) => workOf(room.ledger, party).mine.map(({ itemId }) => itemId);
    expect(ids(juno)).toEqual([work]);
    expect(ids(haru)).toEqual([]);
    room.done(juno, work);
    expect(ids(juno)).toEqual([]);
  });

  it("is also what waits for the owner there: asked, gone up, or stopped, for whoever may take it up", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const asked = room.given(yuna, juno, root);
    const question = room.given(juno, haru, asked);
    room.ask(haru, question, juno);
    room.ask(juno, asked, OWNER);
    room.stop(juno);
    const waits = (party: typeof juno) =>
      workOf(room.ledger, party).waitingForOwner.map(({ itemId }) => itemId);
    expect(waits(juno)).toEqual([asked, question]);
    expect(waits(haru)).toEqual([question]);
    expect(waits(yuna)).toEqual([]);
    room.drop(yuna, asked);
    expect(waits(juno)).toEqual([]);
  });
});
