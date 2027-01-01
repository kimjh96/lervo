// What stands when two hooks that read one state both change it (ADR-1167): each order of their ends.
import { describe, expect, it } from "vitest";

import { withDeliveryChanges } from "../src/terminal-delivery-changes.js";
import {
  EMPTY_TERMINAL_KNOWLEDGE_SESSION,
  type TerminalKnowledgeSession,
} from "../src/terminal-knowledge-session-state.js";

type Fields = Partial<TerminalKnowledgeSession>;
const state = (fields: Fields): TerminalKnowledgeSession => ({
  ...EMPTY_TERMINAL_KNOWLEDGE_SESSION,
  ...fields,
});
const at = (minute: number) => new Date(Date.UTC(2026, 11, 31, 0, minute)).toISOString();

/** The state after two hooks that both read `read` left theirs, in each order of their ends. */
function bothOrders(read: Fields, one: Fields, other: Fields): TerminalKnowledgeSession[] {
  const before = state(read);
  return [
    [one, other],
    [other, one],
  ].map((ends) =>
    ends.reduce<TerminalKnowledgeSession>(
      (current, after) => withDeliveryChanges(current, { before, after: state(after) }),
      before,
    ),
  );
}

describe("what is still to look for after two hooks at once", () => {
  const read = { since: at(0), lastCall: "earlier" };

  it("stays when one looked for it and the other let a command run", () => {
    const heldBefore = [{ until: at(1), rules: {} }];
    const both = bothOrders(
      { unprovenWrites: read, heldBefore },
      {},
      { unprovenWrites: { ...read, lastCall: "command" }, heldBefore },
    );
    // The files of the earlier command are found again, so what was held then is needed too.
    for (const session of both)
      expect(session).toMatchObject({ unprovenWrites: { since: at(0) }, heldBefore });
  });

  it("ends when nothing else was let run, whatever another hook kept", () => {
    for (const session of bothOrders(
      { unprovenWrites: read, heldBefore: [{ until: at(1), rules: {} }] },
      {},
      { unprovenWrites: read, heldBefore: [{ until: at(1), rules: {} }], writtenPaths: ["a.ts"] },
    )) {
      expect(session).not.toHaveProperty("unprovenWrites");
      expect(session).not.toHaveProperty("heldBefore");
      expect(session.writtenPaths).toEqual(["a.ts"]);
    }
  });

  it("starts at the earlier of two commands and keeps what each said of it", () => {
    for (const session of bothOrders(
      {},
      { unprovenWrites: { since: at(1), lastCall: "one", committed: true } },
      { unprovenWrites: { since: at(2), lastCall: "other" } },
    ))
      expect(session.unprovenWrites).toMatchObject({ since: at(1), committed: true });
  });

  it("is settled by a look that read both commands, and not by one that read the first alone", () => {
    const first = { since: at(1), lastCall: "one" };
    const both = withDeliveryChanges(state({ unprovenWrites: first }), {
      before: state({}),
      after: state({ unprovenWrites: { since: at(2), lastCall: "other" } }),
    });
    const settled = (before: TerminalKnowledgeSession) =>
      withDeliveryChanges(both, { before, after: state({}) }).unprovenWrites;
    expect(settled(both)).toBeUndefined();
    expect(settled(state({ unprovenWrites: first }))).toEqual({ since: at(1), lastCall: "other" });
  });

  it("starts where the hook that looked says, when no other hook changed it meanwhile", () => {
    const heldBefore = [{ until: at(1), rules: {} }];
    const before = state({ unprovenWrites: { since: at(0), lastCall: "earlier" }, heldBefore });
    const after = state({ unprovenWrites: { since: at(9), lastCall: "own" } });
    expect(withDeliveryChanges(before, { before, after })).toEqual(after);
    // The file's order of the fields is not the hook's.
    const read = state({ unprovenWrites: { lastCall: "earlier", since: at(0) }, heldBefore });
    expect(withDeliveryChanges(read, { before, after })).toEqual(after);
  });

  it("leaves another hook's when the answer that joined it fails", () => {
    const ofA = state({ unprovenWrites: { since: at(1), lastCall: "A" } });
    const ofB = state({ unprovenWrites: { since: at(2), lastCall: "B" } });
    const both = withDeliveryChanges(ofA, { before: state({}), after: ofB });
    const left = withDeliveryChanges(both, { before: ofB, after: state({}) });
    expect(left.unprovenWrites?.since).toBe(at(1));
  });

  it("takes back only what a failed answer added", () => {
    const added = state({ unprovenWrites: { ...read, lastCall: "failed", committed: true } });
    const back = { before: added, after: state({ unprovenWrites: read }) };
    expect(withDeliveryChanges(added, back).unprovenWrites).toEqual(read);
  });
});

describe("the other checkouts still to look in after two hooks at once", () => {
  const read = { since: at(0), lastCall: "earlier", directories: ["/a"] };

  it("are those of both commits", () => {
    for (const session of bothOrders(
      { committedElsewhere: read },
      { committedElsewhere: { ...read, lastCall: "one", directories: ["/a", "/b"] } },
      { committedElsewhere: { ...read, lastCall: "other", directories: ["/a", "/c"] } },
    ))
      expect([...session.committedElsewhere!.directories].sort()).toEqual(["/a", "/b", "/c"]);
  });

  it("are those the hook that looked leaves, when no other hook changed them meanwhile", () => {
    const before = state({ committedElsewhere: read });
    const after = state({
      committedElsewhere: { since: at(9), lastCall: "own", directories: ["/b"] },
    });
    expect(withDeliveryChanges(before, { before, after })).toEqual(after);
  });

  it("stay when one hook looked there and the other committed there again", () => {
    for (const session of bothOrders(
      { committedElsewhere: read },
      {},
      { committedElsewhere: { ...read, lastCall: "again" } },
    ))
      expect(session.committedElsewhere?.directories).toEqual(["/a"]);
  });
});

it("keeps the actions both hooks' calls named, each once", () => {
  for (const session of bothOrders(
    { actionsTaken: ["commit"] },
    { actionsTaken: ["commit", "push"] },
    { actionsTaken: ["commit", "release"] },
  ))
    expect([...session.actionsTaken!].sort()).toEqual(["commit", "push", "release"]);
});

describe("the rules a read left out, after two hooks at once (ADR-1196)", () => {
  it("keeps what one read named beside what another answer brought", () => {
    for (const session of bothOrders(
      { rulesLeftOut: ["rule_a", "rule_b"] },
      { rulesLeftOut: ["rule_b"] },
      { rulesLeftOut: ["rule_a", "rule_b", "rule_c"] },
    ))
      expect(session.rulesLeftOut).toEqual(["rule_b", "rule_c"]);
  });
});
