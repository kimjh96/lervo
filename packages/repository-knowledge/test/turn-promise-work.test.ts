import { describe, expect, it } from "vitest";

import {
  ownerRuleTurnJudgmentRequest,
  TURN_PROMISE_OLDER_RECORDS,
  TURN_PROMISE_OTHERS_RECORDS,
  TURN_PROMISE_REQUIREMENT,
  turnPromiseCheckWork,
  turnPromiseOlderWork,
  turnPromiseOthersWork,
  type OwnerRuleTurnEvidence,
} from "../src/index.js";
import { TURN_CHECK_RECORDS } from "../src/owner-rule-turn-check-work.js";

type OpenWork = OwnerRuleTurnEvidence["openWork"];

const id = (at: number) => `pli_${at.toString(16).padStart(8, "0")}${"0".repeat(16)}`;
const record = (at: number, more: Partial<OpenWork[number]> = {}): OpenWork[number] => ({
  itemId: id(at),
  title: `Work ${at}`,
  doneWhen: "Merged",
  state: "yours",
  ...more,
});
/** Records changed one minute apart, the first the longest ago. */
const changed = (count: number): OpenWork =>
  Array.from({ length: count }, (_, at) =>
    record(at, { changedAt: new Date(Date.UTC(2026, 11, 1, 0, at)).toISOString() }),
  );
const ids = (work: OpenWork) => work.map(({ itemId }) => itemId);

const judged = (messages: string[], openWork: OpenWork) =>
  ownerRuleTurnJudgmentRequest({
    rules: [TURN_PROMISE_REQUIREMENT],
    evidence: {
      basis: "turn",
      messages,
      messagesRetold: 0,
      actions: [],
      actionsCut: [],
      actionsNotShown: 0,
      earlierTurnNotRead: false,
      records: [],
      openWork,
    },
  }) as unknown as { untrustedTurn: { openWork: OpenWork } };

describe("the records a check of a promise reads (ADR-1131)", () => {
  it("reads the agent's records changed last, newest first, and an older one the message names", () => {
    const work = changed(TURN_CHECK_RECORDS + 5);
    const newest = ids(work).slice(5).toReversed();
    expect(ids(turnPromiseCheckWork("Later.", work))).toEqual(newest);
    expect(ids(turnPromiseCheckWork("Then `pli_00000002`.", work))).toEqual([...newest, id(2)]);
    expect(ids(turnPromiseCheckWork(`Then ${id(2)}.`, work))).toEqual([...newest, id(2)]);
  });

  it("reads another agent's record only where the message names it, beside the agent's own bound", () => {
    const others = { elsewhere: true, others: true } as const;
    const work = [
      ...changed(TURN_CHECK_RECORDS),
      record(100, { ...others, changedAt: "2026-12-20" }),
      record(101, { ...others, changedAt: "2026-12-21" }),
    ];
    const own = ids(work).slice(0, TURN_CHECK_RECORDS).toReversed();
    expect(ids(turnPromiseCheckWork("Later.", work))).toEqual(own);
    expect(ids(turnPromiseCheckWork("Haru goes on (pli_00000064).", work))).toEqual([
      id(100),
      ...own,
    ]);
  });
});

describe("the older records searched for a promise's record (ADR-1138)", () => {
  it("are the agent's own of every conversation that its check does not read", () => {
    const work = [
      ...changed(TURN_CHECK_RECORDS + 3),
      record(1000, { elsewhere: true, changedAt: "2026-11-01" }),
      record(1001, { elsewhere: true, others: true, changedAt: "2026-11-01" }),
    ];
    expect(ids(turnPromiseOlderWork("Later.", work))).toEqual([id(2), id(1), id(0), id(1000)]);
    expect(ids(turnPromiseOlderWork(`Then ${id(1)}.`, work))).toEqual([id(2), id(0), id(1000)]);
    expect(turnPromiseOlderWork("Later.", changed(TURN_CHECK_RECORDS))).toEqual([]);
  });

  it("are the newest of them, so a search keeps one size however many records are open", () => {
    const read = TURN_CHECK_RECORDS + TURN_PROMISE_OLDER_RECORDS;
    const work = changed(read + 2);
    expect(ids(turnPromiseOlderWork("Later.", work))).toEqual(
      ids(work)
        .slice(2, 2 + TURN_PROMISE_OLDER_RECORDS)
        .toReversed(),
    );
    expect(turnPromiseOlderWork("Later.", changed(10 * read))).toHaveLength(
      TURN_PROMISE_OLDER_RECORDS,
    );
    expect(ids(turnPromiseCheckWork(`Then ${id(0)}.`, work))).toContain(id(0));
  });
});

describe("the records of others read before a promise is confirmed (ADR-1198)", () => {
  const others = (count: number) =>
    changed(count).map((record) => ({
      ...record,
      elsewhere: true as const,
      others: true as const,
    }));

  it("are the newest the message does not name, and none of the agent's own", () => {
    const work = [record(1000, { changedAt: "2026-12-20" }), ...others(3)];
    expect(ids(turnPromiseOthersWork("Later.", work))).toEqual([id(2), id(1), id(0)]);
    expect(ids(turnPromiseOthersWork(`Haru has ${id(1)}.`, work))).toEqual([id(2), id(0)]);
    expect(turnPromiseOthersWork("Later.", changed(3))).toEqual([]);
  });

  it("keep one size however many records others have open", () => {
    const work = others(TURN_PROMISE_OTHERS_RECORDS + 2);
    expect(ids(turnPromiseOthersWork("Later.", work))).toEqual(ids(work).slice(2).toReversed());
  });
});

describe("the records a judgment of a turn reads (ADR-1138)", () => {
  it("reads none of another conversation or of other agents, and no mark of them", () => {
    const request = judged(
      ["Later."],
      [
        record(1, { changedAt: "2026-12-01" }),
        record(2, { elsewhere: true }),
        record(3, { elsewhere: true, others: true }),
      ],
    );
    expect(request.untrustedTurn.openWork).toEqual([record(1)]);
    expect(JSON.stringify(request)).not.toMatch(/elsewhere|"others"|changedAt/u);
  });

  it("reads the newest of its conversation, in their order, and an older one its last message names", () => {
    const work = changed(TURN_CHECK_RECORDS + 5);
    const newest = ids(work).slice(5);
    expect(ids(judged(["Later."], work).untrustedTurn.openWork)).toEqual(newest);
    expect(
      ids(judged(["Then pli_00000003.", "Then pli_00000002."], work).untrustedTurn.openWork),
    ).toEqual([id(2), ...newest]);
    expect(ids(judged([], work).untrustedTurn.openWork)).toEqual(newest);
  });

  it("gives newer records of another conversation none of the places", () => {
    const work = [
      ...changed(TURN_CHECK_RECORDS),
      ...Array.from({ length: 5 }, (_, at) =>
        record(1000 + at, { elsewhere: true, changedAt: "2026-12-20T00:00:00.000Z" }),
      ),
    ];
    expect(judged(["Later."], work).untrustedTurn.openWork).toHaveLength(TURN_CHECK_RECORDS);
  });

  it("asks a question of one size however many records are open", () => {
    const size = (count: number) => JSON.stringify(judged(["Later."], changed(count))).length;
    expect(size(TURN_CHECK_RECORDS * 10)).toBeLessThanOrEqual(size(TURN_CHECK_RECORDS) * 1.05);
  });
});
