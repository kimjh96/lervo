import { describe, expect, it } from "vitest";

import {
  claimedLineStretch,
  finishedLineStretch,
  LINE_CHECK_CLAIM_MS,
} from "../src/owner-rule-line-check-cursor.js";
import {
  emptySendBackRecord,
  hasUndelivered,
  MAXIMUM_SEND_BACKS,
  SEND_BACK_RULE_CHARACTERS,
  SEND_BACKS_PER_DENIAL,
  takeUndelivered,
  withJudgedWords,
  type JudgedWords,
  type RuleSendBackRecord,
} from "../src/owner-rule-send-back-record.js";

const now = new Date("2026-12-20T09:00:00.000Z");
const later = (ms: number) => new Date(now.getTime() + ms);
const PATH = "/transcripts/session.jsonl";
const LANGUAGE = "rule_language";
const EVIDENCE = "rule_evidence";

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

const broke = (ruleId: string, quote: string) => ({ ruleId, quote });

/** A record carrying one send-back of `ruleId`, delivered at the transcript size `offset`. */
function deliveredOne(ruleId: string, offset: number): RuleSendBackRecord {
  const found = broke(ruleId, "Now the diffs.");
  const record = withJudgedWords(
    emptySendBackRecord("claude", now),
    judged({ violations: [found], send: [found] }),
  );
  return takeUndelivered(record, later(1_000), offset).record;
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
    expect(hasUndelivered(record)).toBe(true);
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
      judged({ violations: [broke(LANGUAGE, "a")], send: [broke(LANGUAGE, "a")] }),
    );
    // The `Stop` reads an overlapping stretch of the same transcript: the same break.
    const stop = judged({
      source: "turn_judgment",
      range: { start: 50, end: 300 },
      turn: { key: "turn_1", part: "turn" },
      violations: [broke(LANGUAGE, "a"), broke(EVIDENCE, "b")],
      send: [broke(LANGUAGE, "a"), broke(EVIDENCE, "b")],
    });
    const both = withJudgedWords(first, stop);
    expect(both.sendBacks.map((item) => item.ruleId)).toEqual([LANGUAGE, EVIDENCE]);
    // The resident judges the same turn part again, over the stretch the `Stop` recorded.
    const resident = withJudgedWords(both, judged({ ...stop, now: later(60_000) }));
    expect(resident.sendBacks).toHaveLength(2);
    // With no stretch known, the turn part alone names the break it sent back.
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
    // A stretch after the first one is a new break of the same rule.
    const next = withJudgedWords(
      resident,
      judged({
        range: { start: 300, end: 400 },
        violations: [broke(LANGUAGE, "c")],
        send: [broke(LANGUAGE, "c")],
      }),
    );
    expect(next.sendBacks.map((item) => item.quote)).toEqual(["a", "b", "c"]);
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
    const first = takeUndelivered(record, later(1_000), 500);
    expect(first.taken.map((item) => item.quote)).toEqual(["w0", "w1", "w2"]);
    expect(first.taken.every((item) => item.deliveredOffset === 500)).toBe(true);
    const second = takeUndelivered(first.record, later(2_000), 600);
    expect(second.taken.map((item) => item.quote)).toEqual(["w3"]);
    expect(hasUndelivered(second.record)).toBe(false);
    expect(takeUndelivered(second.record, later(3_000), 700).taken).toEqual([]);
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
  const call = (fields: Partial<{ path: string; size: number; now: Date }> = {}) => ({
    provider: "claude" as const,
    path: PATH,
    size: 1_000,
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

  it("moves the cursor to the end of the lines read and records what it found", () => {
    const { record, claim } = claimedLineStretch(null, call())!;
    const found = broke(LANGUAGE, "Now the diffs.");
    const finished = finishedLineStretch(
      record,
      claim,
      {
        end: 900,
        unchecked: 40,
        judged: judged({ range: { start: 0, end: 900 }, violations: [found], send: [found] }),
      },
      later(5_000),
    );
    expect(finished).toMatchObject({
      checkedTo: 900,
      unchecked: { stretches: 1, bytes: 40 },
      sendBacks: [{ quote: "Now the diffs." }],
    });
    expect(finished!.checking).toBeUndefined();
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
    const finding = { end: 1_000, unchecked: 0, judged: null };
    expect(finishedLineStretch(taken.record, first.claim, finding, later(1))).toBeNull();
    expect(finishedLineStretch(null, first.claim, finding, later(1))).toBeNull();
  });

  it("reads another transcript, or one shorter than the cursor, from its start", () => {
    const { record, claim } = claimedLineStretch(null, call())!;
    const finished = finishedLineStretch(
      record,
      claim,
      { end: 1_000, unchecked: 0, judged: null },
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
