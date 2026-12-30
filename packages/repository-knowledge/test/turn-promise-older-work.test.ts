import { describe, expect, it } from "vitest";

import {
  parseTurnPromiseOlderWork,
  TURN_PROMISE_OLDER_WORK_CANDIDATES,
  turnPromiseOlderWorkRequest,
} from "../src/index.js";

const record = (itemId: string) => ({
  itemId,
  title: `Work ${itemId}`,
  doneWhen: "Merged",
  state: "yours",
  changedAt: "2026-12-01T00:00:00.000Z",
  elsewhere: true as const,
});
const older = [record("pli_a"), record("pli_b"), record("pli_c")];
const answer = (records: unknown) => ({ schemaVersion: 1, records });

describe("the search among an agent's older records (ADR-1138)", () => {
  it("shows the message, the promise, and what each record is for", () => {
    const request = turnPromiseOlderWorkRequest({
      lastMessage: "Later I check it.",
      quote: "I check it",
      olderWork: older.slice(0, 1),
    });
    expect(request).toMatchObject({
      untrustedLastMessage: "Later I check it.",
      untrustedQuote: "I check it",
      untrustedRecords: [{ itemId: "pli_a", title: "Work pli_a", doneWhen: "Merged" }],
    });
    expect(JSON.stringify(request)).not.toMatch(/elsewhere|changedAt|yours/u);
  });

  it("takes the records it names from those it was given", () => {
    expect(parseTurnPromiseOlderWork(answer(["pli_c", "pli_x", "pli_a"]), older)).toEqual([
      older[0],
      older[2],
    ]);
    expect(parseTurnPromiseOlderWork(answer([]), older)).toEqual([]);
  });

  it("never reads a record it cannot place, or a broken answer, as none", () => {
    const tooMany = Array.from({ length: TURN_PROMISE_OLDER_WORK_CANDIDATES + 1 }, () => "pli_a");
    for (const value of [
      answer(["pli_x"]),
      answer("pli_a"),
      answer([1]),
      answer(tooMany),
      { records: [] },
      null,
    ])
      expect(() => parseTurnPromiseOlderWork(value, older)).toThrow(TypeError);
  });
});
