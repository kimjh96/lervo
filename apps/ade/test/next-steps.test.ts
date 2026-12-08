import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import {
  namedSteps,
  stepOf,
  stepRead,
  STEPS_CARRIED,
} from "../src/features/conversation/model/next-steps";
import { showsNothing } from "../src/features/conversation/model/shown-items";

const ITEM = "pli_64502687f7352ca6d241ea7f";
const OTHER = "pli_d30b8463aaaaaaaaaaaaaaaa";

const user = (id: string): ConversationItem => ({
  kind: "user_message",
  itemId: id,
  createdAtMs: 1,
  state: "complete",
  text: id,
});
const said = (id: string): ConversationItem => ({
  kind: "agent_message",
  itemId: id,
  createdAtMs: 1,
  state: "complete",
  text: id,
});
/** The core's work_next line, one value per named record (ADR-0731). */
const next = (id: string, values: readonly string[], atMs = 9): ConversationItem => ({
  kind: "lervo_notice",
  itemId: id,
  createdAtMs: atMs,
  state: "complete",
  code: "work_next",
  parameters: Object.fromEntries(values.map((value, index) => [`next${index}`, value])),
});
const ended = (id: string): ConversationItem => ({
  kind: "lervo_notice",
  itemId: id,
  createdAtMs: 5,
  state: "complete",
  code: "turn_ended",
  parameters: {},
});
const eren = () => "agt_eren";

describe("a turn's next steps (ADR-0731)", () => {
  it("reads who gave each record, who holds it, and its whole title", () => {
    expect(stepOf(`${ITEM} agt_yuna agt_eren Build the line  in the app`)).toEqual({
      itemId: ITEM,
      requester: { kind: "agent", agentId: "agt_yuna" },
      holder: { kind: "agent", agentId: "agt_eren" },
      title: "Build the line  in the app",
    });
    // `-` is the person and `lervo` is Lervo; a core before the title sent the record alone.
    expect(stepOf(`${ITEM} - agt_eren Ship`)).toMatchObject({
      requester: { kind: "person" },
      title: "Ship",
    });
    expect(stepOf(`${ITEM} lervo agt_eren Grow`)).toMatchObject({ requester: { kind: "lervo" } });
    expect(stepOf(ITEM)).toEqual({
      itemId: ITEM,
      requester: { kind: "unknown" },
      holder: { kind: "unknown" },
      title: null,
    });
    // A party of a kind this interface does not know is not taken for an agent.
    expect(stepOf(`${ITEM} hub agt_eren T`)).toMatchObject({ requester: { kind: "unknown" } });
    expect(stepOf("")).toBeNull();
  });

  it("goes under the turn's last agent message and draws nothing in its own row", () => {
    const line = next("n1", [`${ITEM} agt_eren agt_eren Mine`, `${OTHER} agt_eren agt_orin Yours`]);
    const items = [user("u1"), said("a1"), said("a2"), ended("e1"), line];
    const named = namedSteps(items, eren);
    expect([...named.keys()]).toEqual(["a2"]);
    expect(named.get("a2")).toMatchObject({ sender: "agt_eren", atMs: 9 });
    expect(named.get("a2")?.steps.map(({ itemId }) => itemId)).toEqual([ITEM, OTHER]);
    expect(showsNothing(line)).toBe(true);
  });

  it("keeps a turn that named none with no steps, and a later line replaces an earlier one", () => {
    const items = [
      user("u1"),
      said("a1"),
      next("n1", [`${ITEM} agt_eren agt_eren A`]),
      next("n2", []),
    ];
    expect(namedSteps(items, eren).get("a1")?.steps).toEqual([]);
  });

  it("never reaches across the owner's next message", () => {
    const items = [said("a1"), user("u1"), next("n1", [`${ITEM} agt_eren agt_eren A`])];
    expect(namedSteps(items, eren).size).toBe(0);
  });

  it("takes at most the values a line carries, each record once", () => {
    const values = Array.from({ length: STEPS_CARRIED + 2 }, (_, index) =>
      index === 1
        ? `${ITEM} - - Again`
        : `${ITEM.slice(0, -2)}${String(index).padStart(2, "0")} - - T`,
    );
    values[0] = `${ITEM} - - First`;
    const steps = namedSteps([said("a1"), next("n1", values)], eren).get("a1")?.steps ?? [];
    expect(steps).toHaveLength(STEPS_CARRIED - 1);
    expect(steps[0]?.title).toBe("First");
  });

  it("reads the change of the agent that gave the record, to the agent that holds it", () => {
    const named = { sender: "agt_eren", steps: [], atMs: 9 };
    const read = (value: string) => stepRead(stepOf(value)!, named, false);
    expect(read(`${ITEM} agt_yuna agt_orin T`)).toEqual({
      itemId: ITEM,
      from: "agt_yuna",
      to: "agt_orin",
      atMs: 9,
    });
    // A record an agent gave itself names it once in the popover: from and to are the same.
    expect(read(`${ITEM} agt_eren agt_eren T`)).toMatchObject({ from: "agt_eren", to: "agt_eren" });
    // No agent stands in for a person or an unknown party: the holder would read as the giver, and
    // its own newest change as what was given (Bora, #1476). Those steps stay words.
    expect(read(`${ITEM} - agt_orin T`)).toBeNull();
    expect(read(`${ITEM} agt_eren - T`)).toBeNull();
    expect(read(ITEM)).toBeNull();
  });

  it("reads a record a person gave or holds with the person as null, once the core reads people", () => {
    const named = { sender: "agt_eren", steps: [], atMs: 9 };
    const read = (value: string) => stepRead(stepOf(value)!, named, true);
    // The owner gave Orin the work: the core reads the change that created it (pli_708067b7).
    expect(read(`${ITEM} - agt_orin T`)).toEqual({
      itemId: ITEM,
      from: null,
      to: "agt_orin",
      atMs: 9,
    });
    // Eren left a question with the owner: it waits for the person.
    expect(read(`${ITEM} agt_eren - T`)).toEqual({
      itemId: ITEM,
      from: "agt_eren",
      to: null,
      atMs: 9,
    });
    expect(read(`${ITEM} agt_yuna agt_orin T`)).toMatchObject({ from: "agt_yuna", to: "agt_orin" });
    // A value from a core before the title names no one, not a person: it still stays words.
    expect(read(ITEM)).toBeNull();
  });

  it("keeps a record Lervo gave or holds as words, never reading Lervo as the person (Bora, #1501)", () => {
    const named = { sender: "agt_eren", steps: [], atMs: 9 };
    for (const people of [true, false]) {
      const read = (value: string) => stepRead(stepOf(value)!, named, people);
      // Lervo asked Eren for work (lervoAsks), and Eren holds it.
      expect(read(`${ITEM} lervo agt_eren Grow the memory`)).toBeNull();
      // Eren gave the result, and the record is back with Lervo.
      expect(read(`${ITEM} lervo lervo Grow the memory`)).toBeNull();
      expect(read(`${ITEM} hub agt_eren T`)).toBeNull();
    }
  });
});
