import { TURN_PROMISE_REQUIREMENT_ID } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import {
  claimedLineStretch,
  finishedLineStretch,
  LINE_CHECK_CLAIM_MS,
} from "../src/owner-rule-line-check-cursor.js";
import {
  emptySendBackRecord,
  MAXIMUM_SEND_BACKS,
  SEND_BACK_RULE_CHARACTERS,
  sendBackCarries,
  SEND_BACKS_PER_DENIAL,
  takeUndelivered,
  undeliveredRuleIds,
  withJudgedWords,
  type JudgedWords,
  type RuleSendBack,
  type RuleSendBackRecord,
} from "../src/owner-rule-send-back-record.js";

const now = new Date("2026-12-20T09:00:00.000Z");
const later = (ms: number) => new Date(now.getTime() + ms);
const PATH = "/transcripts/session.jsonl";
const LANGUAGE = "rule_language";
const EVIDENCE = "rule_evidence";

const noneEnded = () => false;

/** One finished judgment of a stretch of the session's words, of both rules. */
function judged(fields: Partial<JudgedWords> = {}): JudgedWords {
  return {
    source: "line_check",
    path: PATH,
    range: { start: 0, end: 100 },
    subjects: new Map([
      [LANGUAGE, "Conversation language is Korean."],
      [EVIDENCE, "Evidence comes before claims."],
    ]),
    violations: [],
    send: [],
    words: true,
    now,
    ...fields,
  };
}

const broke = (ruleId: string, quote: string, at?: number) => ({
  ruleId,
  quote,
  ...(at === undefined ? {} : { at }),
});

/** A record carrying one send-back of `ruleId`, delivered at the transcript size `offset`. */
function deliveredOne(ruleId: string, offset: number): RuleSendBackRecord {
  const found = broke(ruleId, "Now the diffs.");
  const record = withJudgedWords(
    emptySendBackRecord("claude", now),
    judged({ violations: [found], send: [found] }),
  );
  return takeUndelivered(record, later(1_000), offset, noneEnded).record;
}

describe("the send-back record (ADR-0854)", () => {
  it("adds each break to send back once, of any rule, with the rule's text and the words", () => {
    const record = withJudgedWords(
      emptySendBackRecord("claude", now),
      judged({
        violations: [broke(LANGUAGE, "Now the diffs."), broke(EVIDENCE, "All checks pass.")],
        send: [broke(LANGUAGE, "Now the diffs."), broke(EVIDENCE, "All checks pass.")],
      }),
    );
    expect(record.sendBacks).toMatchObject([
      {
        source: "line_check",
        ruleId: LANGUAGE,
        rule: "Conversation language is Korean.",
        quote: "Now the diffs.",
        path: PATH,
        range: { start: 0, end: 100 },
        outcome: "pending",
      },
      { ruleId: EVIDENCE, rule: "Evidence comes before claims.", quote: "All checks pass." },
    ]);
    expect(record.sendBacks.every((item) => item.deliveredAt === undefined)).toBe(true);
    expect(undeliveredRuleIds(record)).toEqual([LANGUAGE, EVIDENCE]);
  });

  it("adds no break a hold already told, and none of a rule the judgment has no text for", () => {
    const record = withJudgedWords(
      emptySendBackRecord("claude", now),
      judged({
        violations: [broke(LANGUAGE, "Now the diffs."), broke("rule_unknown", "words")],
        send: [broke("rule_unknown", "words")],
      }),
    );
    expect(record.sendBacks).toEqual([]);
  });

  it("sends one break back once, whichever judgment reaches it first", () => {
    const first = withJudgedWords(
      emptySendBackRecord("claude", now),
      judged({ violations: [broke(LANGUAGE, "a", 40)], send: [broke(LANGUAGE, "a", 40)] }),
    );
    // The `Stop` reads the whole turn of the same transcript: the words at 40 are the same break.
    const stop = judged({
      source: "turn_judgment",
      range: { start: 0, end: 300 },
      turn: { key: "turn_1", part: "turn" },
      violations: [broke(LANGUAGE, "a", 40), broke(EVIDENCE, "b", 120)],
      send: [broke(LANGUAGE, "a", 40), broke(EVIDENCE, "b", 120)],
    });
    const both = withJudgedWords(first, stop);
    expect(both.sendBacks.map((item) => [item.ruleId, item.at])).toEqual([
      [LANGUAGE, 40],
      [EVIDENCE, 120],
    ]);
    // The resident judges the same turn part again, over the stretch the `Stop` recorded.
    const resident = withJudgedWords(both, judged({ ...stop, now: later(60_000) }));
    expect(resident.sendBacks).toHaveLength(2);
    // Words of no known place, the provider's last message, are named by the turn part alone.
    const unread = withJudgedWords(
      resident,
      judged({
        ...stop,
        path: null,
        range: null,
        violations: [broke(EVIDENCE, "b")],
        send: [broke(EVIDENCE, "b")],
      }),
    );
    expect(unread.sendBacks).toHaveLength(2);
    // Other words that break the same rule before it is told are told by the same send-back.
    const before = judged({
      ...stop,
      violations: [broke(LANGUAGE, "c", 200)],
      send: [broke(LANGUAGE, "c", 200)],
    });
    expect(withJudgedWords(resident, before).sendBacks).toHaveLength(2);
    // Once it is told at 150, words written after that are a new break, in the same turn as in a
    // later one, and words written before it are still told by it.
    const told = takeUndelivered(resident, later(1_000), 150, noneEnded).record;
    for (const words of [
      before,
      judged({
        range: { start: 300, end: 400 },
        violations: [broke(LANGUAGE, "c", 310)],
        send: [broke(LANGUAGE, "c", 310)],
      }),
    ])
      expect(withJudgedWords(told, words).sendBacks.map((item) => item.quote)).toEqual([
        "a",
        "b",
        "c",
      ]);
    const earlier = broke(LANGUAGE, "d", 90);
    expect(
      withJudgedWords(told, judged({ ...stop, violations: [earlier], send: [earlier] })).sendBacks,
    ).toHaveLength(2);
  });

  it("carries only its own break until delivered, and every earlier break of its rule after", () => {
    const words = judged({
      violations: [broke(LANGUAGE, "a", 40)],
      send: [broke(LANGUAGE, "a", 40)],
    });
    const pending = withJudgedWords(emptySendBackRecord("claude", now), words);
    const [item] = pending.sendBacks;
    const where = { path: PATH };
    // Not delivered yet: recording a later break of its rule adds nothing, since its delivery
    // tells of it, but the send-back carries only the break it names, so a `Stop` still holds it.
    const later60 = broke(LANGUAGE, "c", 60);
    expect(
      withJudgedWords(pending, judged({ violations: [later60], send: [later60] })).sendBacks,
    ).toHaveLength(1);
    expect(sendBackCarries(item!, broke(LANGUAGE, "a", 40), where)).toBe(true);
    expect(sendBackCarries(item!, later60, where)).toBe(false);
    // Delivered at 50: it carries the breaks written before, not after, and nothing of another
    // rule or transcript.
    const [told] = takeUndelivered(pending, later(1_000), 50, noneEnded).record.sendBacks;
    expect(sendBackCarries(told!, broke(LANGUAGE, "b", 45), where)).toBe(true);
    expect(sendBackCarries(told!, later60, where)).toBe(false);
    expect(sendBackCarries(told!, broke(EVIDENCE, "b", 45), where)).toBe(false);
    expect(sendBackCarries(told!, broke(LANGUAGE, "b", 45), { path: "/other.jsonl" })).toBe(false);
    // A place without a transcript names no byte of a known file, so it carries nothing even when
    // the break's place is also without one.
    expect(
      sendBackCarries({ ...told!, path: null }, broke(LANGUAGE, "a", 40), { path: null }),
    ).toBe(false);
  });

  it("settles a delivered send-back kept by later judged words that do not break its rule", () => {
    const record = withJudgedWords(
      deliveredOne(LANGUAGE, 100),
      judged({ range: { start: 100, end: 200 }, now: later(2_000) }),
    );
    expect(record.sendBacks).toMatchObject([
      { outcome: "kept", settledAt: later(2_000).toISOString() },
    ]);
  });

  it("settles a delivered send-back broken again by later words that break its rule", () => {
    const again = broke(LANGUAGE, "Still English.");
    const record = withJudgedWords(
      deliveredOne(LANGUAGE, 100),
      judged({ range: { start: 120, end: 200 }, violations: [again], send: [again] }),
    );
    expect(record.sendBacks).toMatchObject([
      { quote: "Now the diffs.", outcome: "broken_again" },
      { quote: "Still English.", outcome: "pending" },
    ]);
  });

  it("leaves a send-back pending for words before its delivery, with no words, or its rule unjudged", () => {
    const delivered = deliveredOne(LANGUAGE, 100);
    for (const fields of [
      { range: { start: 99, end: 200 } },
      { words: false },
      { subjects: new Map([[EVIDENCE, "Evidence comes before claims."]]) },
      { path: "/transcripts/other.jsonl" },
      { range: null },
    ] satisfies Partial<JudgedWords>[])
      expect(withJudgedWords(delivered, judged(fields)).sendBacks).toMatchObject([
        { outcome: "pending" },
      ]);
    // Never delivered: nothing was sent back to keep.
    const undelivered = withJudgedWords(
      emptySendBackRecord("claude", now),
      judged({ violations: [broke(LANGUAGE, "a")], send: [broke(LANGUAGE, "a")] }),
    );
    expect(
      withJudgedWords(undelivered, judged({ range: { start: 200, end: 300 } })).sendBacks,
    ).toMatchObject([{ outcome: "pending" }]);
  });

  describe("settled by the first judged words after its delivery", () => {
    // Delivered at 100. The `Stop` reads the whole turn: "Now the diffs." at 40, before the
    // delivery, and the turn's next message at 150, after it.
    const stop = (fields: Partial<JudgedWords>) =>
      judged({
        source: "turn_judgment",
        range: { start: 0, end: 300 },
        turn: { key: "turn_1", part: "turn" },
        places: { from: 0, messages: [40, 150] },
        now: later(2_000),
        ...fields,
      });

    it("settles it broken again by a break of its rule after the delivery, and sends that back", () => {
      const again = broke(LANGUAGE, "Now the tests.", 150);
      const record = withJudgedWords(
        deliveredOne(LANGUAGE, 100),
        stop({ violations: [broke(LANGUAGE, "Now the diffs.", 40), again], send: [again] }),
      );
      expect(record.sendBacks).toMatchObject([
        { quote: "Now the diffs.", outcome: "broken_again" },
        { quote: "Now the tests.", at: 150, outcome: "pending" },
      ]);
    });

    it("settles it kept when only the words it was sent back for break the rule", () => {
      const record = withJudgedWords(
        deliveredOne(LANGUAGE, 100),
        stop({ violations: [broke(LANGUAGE, "Now the diffs.", 40)] }),
      );
      expect(record.sendBacks).toMatchObject([{ outcome: "kept" }]);
    });

    it("counts a break in a message the transcript did not hold yet as after the delivery", () => {
      const last = broke(LANGUAGE, "Done.");
      const record = withJudgedWords(
        deliveredOne(LANGUAGE, 100),
        stop({ places: { from: 0, messages: [40, null] }, violations: [last] }),
      );
      expect(record.sendBacks).toMatchObject([{ outcome: "broken_again" }]);
    });

    it("leaves it pending for a judgment that starts past the words right after it", () => {
      // A later line check starts at 200: the message at 150 is not among what it read.
      const delivered = deliveredOne(LANGUAGE, 100);
      for (const places of [
        { from: 200, messages: [220] },
        // Read from before the delivery, with no message after it.
        { from: 0, messages: [40] },
      ])
        expect(
          withJudgedWords(delivered, judged({ range: { start: places.from, end: 300 }, places }))
            .sendBacks,
        ).toMatchObject([{ outcome: "pending" }]);
    });
  });

  it("delivers at most three send-backs at a time, oldest first, at the transcript size", () => {
    let record = emptySendBackRecord("claude", now);
    for (let at = 0; at < SEND_BACKS_PER_DENIAL + 1; at += 1)
      record = withJudgedWords(
        record,
        judged({
          range: { start: at * 10, end: at * 10 + 10 },
          violations: [broke(LANGUAGE, `w${at}`)],
          send: [broke(LANGUAGE, `w${at}`)],
        }),
      );
    const first = takeUndelivered(record, later(1_000), 500, noneEnded);
    expect(first.taken.map((item) => item.quote)).toEqual(["w0", "w1", "w2"]);
    expect(first.taken.every((item) => item.deliveredOffset === 500)).toBe(true);
    const second = takeUndelivered(first.record, later(2_000), 600, noneEnded);
    expect(second.taken.map((item) => item.quote)).toEqual(["w3"]);
    expect(undeliveredRuleIds(second.record)).toEqual([]);
    expect(takeUndelivered(second.record, later(3_000), 700, noneEnded).taken).toEqual([]);
  });

  it("marks a break of an ended rule, never takes it, and gives its place to the next one", () => {
    let record = emptySendBackRecord("claude", now);
    const rules = [LANGUAGE, LANGUAGE, LANGUAGE, EVIDENCE];
    rules.forEach((ruleId, at) => {
      record = withJudgedWords(
        record,
        judged({
          range: { start: at * 10, end: at * 10 + 10 },
          violations: [broke(ruleId, `w${at}`)],
          send: [broke(ruleId, `w${at}`)],
        }),
      );
    });
    const ended = (ruleId: string) => ruleId === LANGUAGE;
    const { record: marked, taken } = takeUndelivered(record, later(1_000), 500, ended);
    expect(taken.map((item) => item.quote)).toEqual(["w3"]);
    expect(marked.sendBacks.map((item) => [item.quote, item.endedAt, item.deliveredAt])).toEqual([
      ["w0", later(1_000).toISOString(), undefined],
      ["w1", later(1_000).toISOString(), undefined],
      ["w2", later(1_000).toISOString(), undefined],
      ["w3", undefined, later(1_000).toISOString()],
    ]);
    expect(undeliveredRuleIds(marked)).toEqual([]);
    // Nothing is left to change, so the same record comes back and nothing is written.
    const again = takeUndelivered(marked, later(2_000), 600, ended);
    expect(again).toEqual({ record: marked, taken: [] });
    expect(again.record).toBe(marked);
  });

  it("keeps the newest send-backs to its bound and cuts a long rule's text", () => {
    let record = emptySendBackRecord("claude", now);
    for (let at = 0; at < MAXIMUM_SEND_BACKS + 6; at += 1)
      record = withJudgedWords(
        record,
        judged({
          range: { start: at * 10, end: at * 10 + 10 },
          subjects: new Map([[LANGUAGE, "x".repeat(SEND_BACK_RULE_CHARACTERS * 2)]]),
          violations: [broke(LANGUAGE, `w${at}`)],
          send: [broke(LANGUAGE, `w${at}`)],
        }),
      );
    expect(record.sendBacks).toHaveLength(MAXIMUM_SEND_BACKS);
    expect(record.sendBacks[0]!.quote).toBe("w6");
    expect(record.sendBacks[0]!.rule).toHaveLength(SEND_BACK_RULE_CHARACTERS);
  });
});

describe("the line check's cursor (ADR-0854)", () => {
  const call = (
    fields: Partial<{ path: string; size: number; ownStart: number; now: Date }> = {},
  ) => ({
    provider: "claude" as const,
    path: PATH,
    size: 1_000,
    ownStart: 0,
    now,
    ...fields,
  });

  it("claims from where the last check stopped to the transcript's size, one check at a time", () => {
    const claimed = claimedLineStretch(null, call());
    expect(claimed?.claim).toEqual({ path: PATH, start: 0, end: 1_000, since: now.toISOString() });
    // A younger claim is in flight: no second check of the session.
    expect(
      claimedLineStretch(claimed!.record, call({ size: 1_500, now: later(1_000) })),
    ).toBeNull();
    // Its check stopped without finishing: the stretch is taken over, from the same start.
    const taken = claimedLineStretch(
      claimed!.record,
      call({ size: 1_500, now: later(LINE_CHECK_CLAIM_MS) }),
    );
    expect(taken?.claim).toMatchObject({ start: 0, end: 1_500 });
  });

  it("starts after the lines a session copied from the one it continues, and only the first time", () => {
    const { record, claim } = claimedLineStretch(null, call({ ownStart: 700 }))!;
    expect(claim).toMatchObject({ start: 700, end: 1_000 });
    const read = { end: 1_000, unchecked: 0, retold: 0, judged: null };
    const finished = finishedLineStretch(record, claim, read, now)!;
    expect(claimedLineStretch(finished, call({ size: 1_200, ownStart: 700 }))?.claim).toMatchObject(
      { start: 1_000, end: 1_200 },
    );
  });

  it("moves the cursor to the end of the lines read and records what it found", () => {
    const { record, claim } = claimedLineStretch(null, call())!;
    const found = broke(LANGUAGE, "Now the diffs.");
    const finished = finishedLineStretch(
      record,
      claim,
      {
        end: 900,
        unchecked: 40,
        retold: 2,
        judged: judged({ range: { start: 0, end: 900 }, violations: [found], send: [found] }),
      },
      later(5_000),
    );
    expect(finished).toMatchObject({
      checkedTo: 900,
      unchecked: { stretches: 1, bytes: 40 },
      retold: { messages: 2, earlierNotCounted: false },
      sendBacks: [{ quote: "Now the diffs." }],
    });
    expect(finished!.checking).toBeUndefined();
    // A record from before the count keeps saying so once it counts; one that released its stretch
    // unread has counted nothing and stays unknown.
    const { retold: _none, ...earlier } = record;
    const next = (from: RuleSendBackRecord, retold: number | null) =>
      finishedLineStretch(from, claim, { end: 0, unchecked: 0, retold, judged: null }, later(1));
    expect(next(earlier, null)).not.toHaveProperty("retold");
    const counted = next(earlier, 3)!;
    expect(counted.retold).toEqual({ messages: 3, earlierNotCounted: true });
    const again = { ...counted, checking: record.checking! };
    expect(next(again, 2)!.retold).toEqual({ messages: 5, earlierNotCounted: true });
    expect(next(again, null)!.retold).toEqual({ messages: 3, earlierNotCounted: true });
    // The next call reads on from there; nothing new is nothing to claim.
    expect(claimedLineStretch(finished, call({ size: 1_000 }))?.claim).toMatchObject({
      start: 900,
    });
    expect(claimedLineStretch(finished, call({ size: 900 }))).toBeNull();
  });

  it("finishes nothing once another check took the stretch over", () => {
    const first = claimedLineStretch(null, call())!;
    const taken = claimedLineStretch(
      first.record,
      call({ size: 1_200, now: later(LINE_CHECK_CLAIM_MS) }),
    )!;
    const finding = { end: 1_000, unchecked: 0, retold: 0, judged: null };
    expect(finishedLineStretch(taken.record, first.claim, finding, later(1))).toBeNull();
    expect(finishedLineStretch(null, first.claim, finding, later(1))).toBeNull();
  });

  it("reads another transcript, or one shorter than the cursor, from its start", () => {
    const { record, claim } = claimedLineStretch(null, call())!;
    const finished = finishedLineStretch(
      record,
      claim,
      { end: 1_000, unchecked: 0, retold: 0, judged: null },
      later(1),
    )!;
    expect(
      claimedLineStretch(finished, call({ path: "/transcripts/other.jsonl", size: 300 }))?.claim,
    ).toMatchObject({ path: "/transcripts/other.jsonl", start: 0, end: 300 });
    expect(claimedLineStretch(finished, call({ size: 400 }))?.claim).toMatchObject({
      start: 0,
      end: 400,
    });
  });
});

describe("a send-back of promises (ADR-1118)", () => {
  const work = { agentId: "agt_noel", endedAt: now.toISOString(), through: 7 };
  const promised = (record: RuleSendBackRecord, quote: string, at: number) => {
    const found = broke(TURN_PROMISE_REQUIREMENT_ID, quote, at);
    return withJudgedWords(
      record,
      judged({
        subjects: new Map([[TURN_PROMISE_REQUIREMENT_ID, "Every promise has a record."]]),
        violations: [found],
        send: [found],
        promise: { ...work, quotes: [quote] },
      }),
    );
  };

  it("stands for its own promise alone, since a record may cover it before it is told", () => {
    const one = promised(emptySendBackRecord("claude", now), "I will count again.", 40);
    const two = promised(one, "I will report tomorrow.", 400);
    expect(two.sendBacks.map(({ quote }) => quote)).toEqual([
      "I will count again.",
      "I will report tomorrow.",
    ]);
    // The same promise judged again adds nothing.
    expect(promised(two, "I will report tomorrow.", 400).sendBacks).toHaveLength(2);
  });

  it("takes no other break's place in a denial while it waits to be asked again", () => {
    let record = emptySendBackRecord("claude", now);
    for (let at = 1; at <= SEND_BACKS_PER_DENIAL; at += 1)
      record = promised(record, `Promise ${at}.`, at);
    const found = broke(LANGUAGE, "Now the diffs.", 500);
    record = withJudgedWords(record, judged({ violations: [found], send: [found] }));
    const waits = ({ promise }: RuleSendBack) => promise !== undefined;
    const { record: told, taken } = takeUndelivered(record, later(1_000), 600, noneEnded, waits);
    expect(taken.map(({ ruleId }) => ruleId)).toEqual([LANGUAGE]);
    const again = takeUndelivered(told, later(2_000), 700, noneEnded, waits);
    expect(again).toEqual({ record: told, taken: [] });
    expect(takeUndelivered(told, later(3_000), 800, noneEnded).taken).toHaveLength(3);
  });
});
