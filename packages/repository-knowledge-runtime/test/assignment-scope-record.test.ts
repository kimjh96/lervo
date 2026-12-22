import { describe, expect, it } from "vitest";

import {
  claimAssignments,
  hasNarrowerUndelivered,
  isAssignmentScopes,
  MAXIMUM_ASSIGNMENT_SCOPES,
  returnNarrower,
  settleAssignment,
  takeNarrower,
  type AssignmentScopes,
  type AssignmentToJudge,
} from "../src/assignment-scope-record.js";

const at = (minute: number) => new Date(Date.UTC(2026, 11, 22, 3, minute));
const made = (n: number): AssignmentToJudge => ({
  itemId: `pli_${n}`,
  createdAt: at(n).toISOString(),
  others: [],
  title: `work ${n}`,
  doneWhen: `done ${n}`,
});
const narrower = {
  result: "narrower" as const,
  quote: "모두에게",
  leftOut: "나머지",
  saidAt: at(0).toISOString(),
};
/** Assignments 1 to `count`, each claimed and found narrower. */
const allNarrower = (count: number): AssignmentScopes => {
  const items = Array.from({ length: count }, (_, index) => made(index + 1));
  return items.reduce(
    (scopes, { itemId }) => settleAssignment(scopes, itemId, narrower, at(50)),
    claimAssignments(undefined, items, at(40)).scopes,
  );
};

describe("a session's judged assignments (ADR-0883)", () => {
  it("claims each once, and settles only one still pending", () => {
    const first = claimAssignments(undefined, [made(1)], at(5));
    const second = claimAssignments(first.scopes, [made(1), made(2)], at(6));
    expect(second.claimed.map(({ itemId }) => itemId)).toEqual(["pli_2"]);
    const settled = settleAssignment(second.scopes, "pli_1", narrower, at(7));
    expect(settleAssignment(settled, "pli_1", { result: "covers" }, at(8))).toEqual(settled);
    expect(settled.entries.map(({ result }) => result)).toEqual(["narrower", "pending"]);
    expect(isAssignmentScopes(JSON.parse(JSON.stringify(settled)))).toBe(true);
  });

  it("lets the oldest go at its bound, counts them, and never judges one of them again", () => {
    const items = Array.from({ length: MAXIMUM_ASSIGNMENT_SCOPES + 2 }, (_, n) => made(n));
    const { scopes } = claimAssignments(undefined, items, at(200));
    expect(scopes.entries).toHaveLength(MAXIMUM_ASSIGNMENT_SCOPES);
    expect(scopes.dropped).toEqual({ count: 2, through: at(1).toISOString() });
    expect(claimAssignments(scopes, items, at(201)).claimed).toEqual([]);
  });

  it("delivers a few at a time, oldest first, each once", () => {
    const first = takeNarrower(allNarrower(4), at(51));
    expect(first.taken.map(({ itemId }) => itemId)).toEqual(["pli_1", "pli_2", "pli_3"]);
    const second = takeNarrower(first.scopes, at(52));
    expect(second.taken.map(({ itemId }) => itemId)).toEqual(["pli_4"]);
    expect(hasNarrowerUndelivered(second.scopes)).toBe(false);
  });

  it("takes back only the delivery that still stands", () => {
    const { scopes, taken } = takeNarrower(allNarrower(1), at(51));
    const again = returnNarrower(scopes, taken);
    expect(hasNarrowerUndelivered(again)).toBe(true);
    const later = takeNarrower(again, at(52)).scopes;
    expect(returnNarrower(later, taken)).toEqual(later);
  });

  it("does not read a list it did not write", () => {
    const [entry] = allNarrower(1).entries;
    const dropped = { count: 0, through: null };
    expect(isAssignmentScopes({ entries: [{ ...entry, quote: 1 }], dropped })).toBe(false);
    expect(isAssignmentScopes({ entries: [{ ...entry, result: "fine" }], dropped })).toBe(false);
    expect(isAssignmentScopes({ entries: [] })).toBe(false);
  });
});
