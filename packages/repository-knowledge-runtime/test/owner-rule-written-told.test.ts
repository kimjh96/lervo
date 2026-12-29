import { describe, expect, it } from "vitest";

import {
  writtenBreakState,
  type WrittenBreak,
  type WrittenLinePresence,
} from "../src/owner-rule-written-break.js";
import { firstWrittenRecord, type WrittenRecord } from "../src/owner-rule-written-record.js";
import {
  WRITTEN_BREAKS_PER_ASK,
  askWrittenBreaks,
  leaveOutWrittenBreaks,
  openWrittenBreaks,
  returnWrittenBreaks,
  settleWrittenBreaks,
  takeWrittenBreaks,
  untoldWrittenBreaks,
} from "../src/owner-rule-written-told.js";

const at = (minute: number) => new Date(Date.UTC(2026, 11, 25, 10, minute));
const iso = (minute: number) => at(minute).toISOString();
const LINE = "wait(500);";

const broken = (id: string, fields: Partial<WrittenBreak> = {}): WrittenBreak => ({
  id,
  ruleId: "rule_a",
  rule: "Name each value.",
  ruleWords: "Name each value.",
  path: "a.ts",
  quote: "wait(500)",
  reason: "It is a literal.",
  commit: "c1",
  branch: "main",
  foundAt: iso(2),
  ...fields,
});
const holding = (...breaks: WrittenBreak[]): WrittenRecord => ({
  ...firstWrittenRecord("/w", "base", at(0)),
  breaks,
});
const look = (
  presence: WrittenLinePresence = "present",
  { lines = [LINE] as string[] | null, ended = false } = {},
) => ({
  presence: () => presence,
  lines: () => lines,
  ended: () => ended,
});
const states = (record: WrittenRecord) => record.breaks.map(writtenBreakState);
/** One break told at minute 3, with the line it stood on. */
const told = () => takeWrittenBreaks(holding(broken("1")), look(), at(3)).record;

describe("a written break told by a denied call (ADR-0968)", () => {
  it("goes with every other one at once, and once (ADR-1041)", () => {
    const ids = Array.from({ length: 64 }, (_, index) => `${index}`);
    const first = takeWrittenBreaks(holding(...ids.map((id) => broken(id))), look(), at(3));
    expect(first.taken.map((item) => item.told.id)).toEqual(ids);
    expect(takeWrittenBreaks(first.record, look(), at(4)).record).toBe(first.record);
  });

  it("is only counted until a turn's end names it or it is told again (ADR-1041)", () => {
    const record = leaveOutWrittenBreaks(told(), new Set(["1"]));
    expect(record.breaks[0]!.leftOut).toBe(true);
    const asked = askWrittenBreaks(record, look(), at(4), WRITTEN_BREAKS_PER_ASK).record.breaks[0]!;
    expect([asked.leftOut, asked.askedAt]).toEqual([undefined, iso(4)]);
    const again = holding({ ...record.breaks[0]!, turnEndedAt: iso(4), tellAgain: "upheld" });
    expect(takeWrittenBreaks(again, look(), at(5)).record.breaks[0]!.leftOut).toBeUndefined();
  });

  it("is not told when its line is gone, its rule ended, or it was not looked at", () => {
    const record = holding(broken("1"));
    const gone = takeWrittenBreaks(record, look("gone"), at(3));
    expect([gone.taken, states(gone.record)]).toEqual([[], ["gone_before_delivery"]]);
    const ended = takeWrittenBreaks(record, look("present", { ended: true }), at(3));
    expect([ended.taken, states(ended.record)]).toEqual([[], ["rule_ended"]]);
    const other = takeWrittenBreaks(record, look("not_looked"), at(3));
    expect(other.record).toBe(record);
    expect(untoldWrittenBreaks(other.record)).toHaveLength(1);
    // A file that cannot be read is told: only a line seen gone is not.
    expect(takeWrittenBreaks(record, look("unknown"), at(3)).taken).toHaveLength(1);
  });

  it("is as it was before when the hook that took it gave no answer, told again or not", () => {
    const again = broken("1", { deliveredAt: iso(1), turnEndedAt: iso(2), tellAgain: "upheld" });
    for (const before of [broken("1"), again]) {
      const { record, taken } = takeWrittenBreaks(holding(before), look(), at(3));
      expect(states(record)).toEqual(["delivered"]);
      expect(returnWrittenBreaks(record, taken).breaks).toEqual([before]);
    }
  });

  it("is not taken back once something was said of it", () => {
    const { record, taken } = takeWrittenBreaks(holding(broken("1")), look(), at(3));
    const answer = { kind: "later" as const, item: "pli_1", at: iso(3) };
    const answered = { ...record, breaks: [{ ...record.breaks[0]!, answer }] };
    expect(states(returnWrittenBreaks(answered, taken))).toEqual(["postponed"]);
  });
});

describe("the breaks a checkout still owes an answer for (ADR-1041)", () => {
  it("are the told ones that stand or cannot be read; the others are counted or left out", () => {
    const found = (seen: ReturnType<typeof look>) => {
      const { open, elsewhere, untold } = openWrittenBreaks(
        { ...told(), breaks: [...told().breaks, broken("2")] },
        seen,
      );
      return [open.map(({ id }) => id), elsewhere, untold];
    };
    expect(found(look())).toEqual([["1"], 0, 1]);
    expect(found(look("unknown", { lines: null }))).toEqual([["1"], 0, 1]);
    expect(found(look("not_looked", { lines: null }))).toEqual([[], 1, 1]);
    expect(found(look("gone"))).toEqual([[], 0, 1]);
    expect(found(look("present", { lines: ["wait(500); // settle"] }))).toEqual([[], 0, 1]);
    expect(found(look("present", { ended: true }))).toEqual([[], 0, 1]);
  });
});

describe("a told break at a turn's end (ADR-1020)", () => {
  it("is asked about while its line stands as it was told and nothing was said of it", () => {
    const { record, asked } = askWrittenBreaks(told(), look(), at(4), WRITTEN_BREAKS_PER_ASK);
    expect(asked.map((item) => item.told.id)).toEqual(["1"]);
    // The held end is not the end of its turn; the next one is, and says nothing was said.
    const held = settleWrittenBreaks(record, look(), true, at(4));
    expect(states(held)).toEqual(["delivered"]);
    const over = settleWrittenBreaks(held, look(), false, at(5));
    expect(states(over)).toEqual(["unanswered"]);
    // Each later turn asks once more, until something is said.
    expect(askWrittenBreaks(over, look(), at(6), WRITTEN_BREAKS_PER_ASK).asked).toHaveLength(1);
  });

  it("is as it was before when the end that asked gave no answer, asked before or not", () => {
    const counted = broken("1", { deliveredAt: iso(3), leftOut: true });
    for (const before of [
      counted,
      { ...counted, turnEndedAt: iso(4) },
      { ...counted, askedAt: iso(4), turnEndedAt: iso(5) },
    ]) {
      const { record, asked } = askWrittenBreaks(
        holding(before),
        look(),
        at(6),
        WRITTEN_BREAKS_PER_ASK,
      );
      expect(record.breaks[0]!.leftOut).toBeUndefined();
      expect(returnWrittenBreaks(record, asked).breaks).toEqual([before]);
      // Another process ended the turn since: what it wrote stays.
      // So does what another turn's end asked meanwhile.
      for (const since of [{ turnEndedAt: iso(7) }, { askedAt: iso(7) }]) {
        const later = { ...record, breaks: [{ ...record.breaks[0]!, ...since }] };
        expect(returnWrittenBreaks(later, asked)).toEqual(later);
      }
    }
  });

  it("is not asked about when it is gone, unread, reworded, answered, or its rule ended", () => {
    for (const seen of [
      look("gone"),
      look("unknown"),
      look("not_looked"),
      look("present", { lines: ["wait(500); // settle"] }),
    ]) {
      const { record, asked } = askWrittenBreaks(told(), seen, at(4), WRITTEN_BREAKS_PER_ASK);
      expect([asked, states(record)]).toEqual([[], ["delivered"]]);
    }
    const ended = askWrittenBreaks(
      told(),
      look("present", { ended: true }),
      at(4),
      WRITTEN_BREAKS_PER_ASK,
    );
    expect([ended.asked, states(ended.record)]).toEqual([[], ["rule_ended"]]);
    const later = { kind: "later" as const, item: "pli_1", at: iso(3) };
    const held = holding(broken("1", { deliveredAt: iso(3), answer: later }));
    expect(askWrittenBreaks(held, look(), at(4), WRITTEN_BREAKS_PER_ASK).asked).toEqual([]);
  });

  it("asks about ten at once and counts the rest", () => {
    const many = holding(
      ...Array.from({ length: 12 }, (_, index) => broken(`${index}`, { deliveredAt: iso(3) })),
    );
    const { asked, more } = askWrittenBreaks(many, look(), at(4), WRITTEN_BREAKS_PER_ASK);
    expect([asked.length, more]).toEqual([10, 2]);
  });

  it("is corrected in the turn or later, by when its line went", () => {
    const settle = (record: WrittenRecord, seen: WrittenLinePresence, minute: number) =>
      settleWrittenBreaks(record, look(seen), false, at(minute));
    expect(states(settle(told(), "gone", 4))).toEqual(["corrected_in_turn"]);
    const standing = settle(told(), "present", 4);
    expect(states(standing)).toEqual(["unanswered"]);
    expect(settle(standing, "present", 5)).toBe(standing);
    expect(states(settle(standing, "gone", 5))).toEqual(["corrected_later"]);
  });

  it("says it could not be looked at, and when it was corrected after that is not in the turn", () => {
    for (const presence of ["unknown", "not_looked"] as const) {
      const unseen = settleWrittenBreaks(told(), look(presence), false, at(4));
      expect(states(unseen), presence).toEqual(["unseen"]);
      const gone = settleWrittenBreaks(unseen, look("gone"), false, at(5));
      expect(states(gone), presence).toEqual(["corrected_later"]);
    }
  });

  it("goes to a review when its line reads otherwise, or stands less often, than it was told", () => {
    const twice = takeWrittenBreaks(
      holding(broken("1")),
      look("present", { lines: [LINE, LINE] }),
      at(3),
    ).record;
    for (const [record, lines] of [
      [told(), ["wait(500); // settle"]],
      [twice, [LINE]],
    ] as const) {
      const next = settleWrittenBreaks(
        record,
        look("present", { lines: [...lines] }),
        false,
        at(4),
      );
      expect(states(next)).toEqual(["disputed"]);
      expect(next.breaks[0]).toMatchObject({
        answer: { kind: "changed" },
        review: { state: "waiting", attempts: 0 },
      });
    }
    // Lines that were not read say nothing of a change.
    const unread = settleWrittenBreaks(told(), look("present", { lines: null }), false, at(4));
    expect(states(unread)).toEqual(["unanswered"]);
  });

  it("closes an answered or postponed break once its line is gone", () => {
    const answer = { kind: "not_a_break" as const, words: "allowed", at: iso(3) };
    const review = { state: "waiting" as const, attempts: 0 };
    const later = { kind: "later" as const, item: "pli_1", at: iso(3) };
    const record = holding(
      broken("1", { deliveredAt: iso(3), answer, review }),
      broken("2", { deliveredAt: iso(3), answer: later }),
    );
    expect(states(record)).toEqual(["disputed", "postponed"]);
    const gone = settleWrittenBreaks(record, look("gone"), false, at(4));
    expect(states(gone)).toEqual(["corrected_in_turn", "corrected_in_turn"]);
  });
});

describe("a break no call was denied for, at a turn's end (ADR-1123)", () => {
  const again = { deliveredAt: iso(3), turnEndedAt: iso(4), tellAgain: "upheld" as const };

  it("is told and asked about with those told before, and given back whole", () => {
    const before = holding(broken("new"), broken("again", again), told().breaks[0]!);
    const { record, asked } = askWrittenBreaks(before, look(), at(5), WRITTEN_BREAKS_PER_ASK);
    expect(asked.map((item) => item.told.id)).toEqual(["new", "again", "1"]);
    expect(record.breaks[0]).toMatchObject({ deliveredAt: iso(5), askedAt: iso(5), lines: [LINE] });
    expect(record.breaks[1]).toMatchObject({ toldAgainAt: iso(5), askedAt: iso(5) });
    expect(record.breaks[1]!.tellAgain).toBeUndefined();
    expect(states(record)).toEqual(["delivered", "delivered", "delivered"]);
    expect(returnWrittenBreaks(record, asked).breaks).toEqual(before.breaks);
    expect(states(settleWrittenBreaks(record, look(), false, at(6)))).toEqual(
      Array(3).fill("unanswered"),
    );
  });

  it("counts those past the most it may ask about, untold", () => {
    const before = holding(broken("1"), broken("2"), broken("3"));
    const { record, asked, more } = askWrittenBreaks(before, look(), at(5), 1);
    expect([asked.length, more, states(record)]).toEqual([
      1,
      2,
      ["delivered", "undelivered", "undelivered"],
    ]);
  });

  it("stays untold while its line stands or cannot be seen, and is done once it is gone", () => {
    const record = holding(broken("1"));
    for (const presence of ["present", "unknown", "not_looked"] as const)
      expect(settleWrittenBreaks(record, look(presence), false, at(5)), presence).toBe(record);
    expect(states(settleWrittenBreaks(record, look("gone"), false, at(5)))).toEqual([
      "gone_before_delivery",
    ]);
  });
});
