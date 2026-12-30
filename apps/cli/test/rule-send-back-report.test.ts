import type { RuleSendBack, RuleSendBackRecord } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { formatSendBackSummary, sendBackSummary } from "../src/rule-send-back-report.js";

const item = (quote: string, fields: Partial<RuleSendBack> = {}): RuleSendBack => ({
  id: `rsb_${quote}`,
  source: "line_check",
  ruleId: "rule_language",
  rule: "Conversation language is Korean.",
  quote,
  path: "/t.jsonl",
  range: { start: 0, end: 10 },
  foundAt: "2026-12-20T09:00:00.000Z",
  outcome: "pending",
  ...fields,
});
const delivered = { deliveredAt: "2026-12-20T09:01:00.000Z", deliveredOffset: 20 };

const record = (
  sendBacks: RuleSendBack[],
  fields: Partial<RuleSendBackRecord> = {},
): RuleSendBackRecord => ({
  provider: "claude",
  transcriptPath: "/t.jsonl",
  checkedTo: 20,
  unchecked: { stretches: 1, bytes: 300 },
  retold: { messages: 0, earlierNotCounted: false },
  sendBacks,
  updatedAt: "2026-12-20T09:02:00.000Z",
  ...fields,
});

describe("the send-back report (ADR-0854)", () => {
  it("counts each send-back by what became of it, and the words no line check read", () => {
    const summary = sendBackSummary(
      {
        records: [
          record([
            item("old", { foundAt: "2026-12-19T09:00:00.000Z" }),
            item("a"),
            item("b", { ...delivered }),
            item("e", { endedAt: "2026-12-20T09:01:00.000Z" }),
          ]),
          record([
            item("c", { ...delivered, outcome: "kept", source: "turn_judgment" }),
            item("d", { ...delivered, outcome: "broken_again" }),
          ]),
        ],
        unreadable: 1,
      },
      new Date("2026-12-20T00:00:00.000Z"),
    );
    expect(summary).toMatchObject({
      sessions: 2,
      unreadable: 1,
      states: { undelivered: 1, rule_ended: 1, pending: 1, kept: 1, broken_again: 1 },
      unchecked: { stretches: 2, bytes: 600 },
    });
    expect(summary.sendBacks.map((sent) => sent.quote)).toEqual(["a", "b", "e", "c", "d"]);
    const lines = formatSendBackSummary(summary);
    expect(lines[0]).toBe(
      "Rule send-backs (ADR-0854): 5 in 2 sessions: 1 kept after, 1 broken again after, 1 delivered with no judged words since, 1 not delivered: no tool call since, 1 not delivered: their rule has ended, 0 not delivered: a record opened since covers them.",
    );
    expect(lines[1]).toContain("1 session records could not be read; their send-backs are unknown");
    expect(lines[2]).toContain("2 stretches (600 bytes) of words were not judged");
    expect(lines[5]).toContain('"e" (not delivered: its rule has ended)');
    expect(lines[6]).toContain('rule_language (turn_judgment): "c" (kept after)');
  });

  it("says how many messages nothing judged, and which records do not count them", () => {
    const since = new Date("2026-12-20T00:00:00.000Z");
    const read = (...records: RuleSendBackRecord[]) =>
      sendBackSummary({ records, unreadable: 0 }, since);
    const { retold: _none, ...earlier } = record([]);
    const summary = read(
      record([], { retold: { messages: 2, earlierNotCounted: false } }),
      record([], { retold: { messages: 5, earlierNotCounted: true } }),
      earlier,
    );
    expect(summary.retold).toEqual({ messages: 7, sessionsNotCounted: 2 });
    const text = formatSendBackSummary(summary).join("\n");
    expect(text).toContain("7 messages were recorded only in the provider's words");
    expect(text).toContain("2 session records are older than the count of messages");
    // Every record counts them and none held one: there is nothing to say.
    expect(formatSendBackSummary(read(record([]))).join("\n")).not.toContain("messages");
  });

  it("says the records are per session when asked for one agent", () => {
    expect(formatSendBackSummary(null)).toEqual([
      "Rule send-backs are kept per session, not per agent; run without --agent to see them.",
    ]);
  });
});
