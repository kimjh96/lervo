import { describe, expect, it } from "vitest";

import {
  TURN_PROMISE_CHECK_TASK,
  TURN_PROMISE_OLDER_WORK_TASK,
  turnPromiseCheckWork,
} from "@lervo/repository-knowledge";

import { checkTurnPromise, type OwnerRuleTurnAsk } from "../src/index.js";

const id = (at: number) => `pli_${at.toString(16).padStart(24, "0")}`;
/** Records changed one minute apart, the first the longest ago. */
const work = (count: number) =>
  Array.from({ length: count }, (_, at) => ({
    itemId: id(at),
    title: `Work ${at}`,
    doneWhen: "Merged",
    state: "yours",
    changedAt: new Date(Date.UTC(2026, 11, 1, 0, at)).toISOString(),
  }));

interface Asked {
  task: string;
  tier: string | undefined;
  records: string[];
}

/** Checks the promise for which only `covering` is a record; `search` answers the older records. */
async function check(input: {
  open: ReturnType<typeof work>;
  covering: string | null;
  search?: string[] | "failed";
  failsAt?: number;
}) {
  const asked: Asked[] = [];
  const ask: OwnerRuleTurnAsk = async ({ tier, request }) => {
    const { task, untrustedOpenWork, untrustedRecords } = request as unknown as {
      task: string;
      untrustedOpenWork?: { itemId: string }[];
      untrustedRecords?: { itemId: string }[];
    };
    const records = (untrustedOpenWork ?? untrustedRecords ?? []).map(({ itemId }) => itemId);
    asked.push({ task, tier, records });
    if (asked.length === input.failsAt) return { status: "failed", reason: "timeout" };
    if (task === TURN_PROMISE_OLDER_WORK_TASK)
      return input.search === "failed" || input.search === undefined
        ? { status: "failed", reason: "timeout" }
        : { status: "answered", value: { schemaVersion: 1, records: input.search } };
    const record = records.find((itemId) => itemId === input.covering) ?? null;
    return { status: "answered", value: { schemaVersion: 1, promise: true, why: "It.", record } };
  };
  const result = await checkTurnPromise(ask, {
    lastMessage: "Later I check it.",
    quote: "I check it",
    openWork: input.open,
  });
  return { verdict: result?.verdict ?? null, asked };
}

const OLDER = 5;
/** How many records the check reads of an agent that has more. */
const READ = turnPromiseCheckWork("", work(1_000)).length;
const open = work(READ + OLDER);
const newestFirst = open.toReversed().map(({ itemId }) => itemId);
const recent = newestFirst.slice(0, READ);
const older = newestFirst.slice(READ);

describe("the check of a promise with more records open than it reads (ADR-1138)", () => {
  it("reads the older record that covers it, and does not confirm the promise", async () => {
    const { verdict, asked } = await check({ open, covering: id(1), search: [id(3), id(1)] });
    expect(verdict).toBe("no_violation");
    expect(asked).toEqual([
      {
        task: TURN_PROMISE_OLDER_WORK_TASK,
        tier: undefined,
        records: older,
      },
      { task: TURN_PROMISE_CHECK_TASK, tier: "strong", records: [...recent, id(3), id(1)] },
    ]);
  });

  it("confirms a promise that no record covers, whether or not the search names some", async () => {
    for (const search of [[id(3)], []])
      expect((await check({ open, covering: null, search })).verdict).toBe("violation");
  });

  it("finds the recent record that covers it when the search names none", async () => {
    const { verdict } = await check({ open, covering: recent[0]!, search: [] });
    expect(verdict).toBe("no_violation");
  });

  it("searches nothing when the check reads every record", async () => {
    const { verdict, asked } = await check({ open: work(READ), covering: null });
    expect([verdict, asked.map(({ task }) => task)]).toEqual([
      "violation",
      [TURN_PROMISE_CHECK_TASK],
    ]);
  });

  it("leaves a promise unchecked, and asks no more, when the search does not finish", async () => {
    for (const search of ["failed" as const, [id(9_999)]]) {
      const { verdict, asked } = await check({ open, covering: null, search });
      expect([verdict, asked.length]).toEqual([null, 1]);
    }
    expect((await check({ open, covering: null, search: [], failsAt: 2 })).verdict).toBeNull();
  });
});
