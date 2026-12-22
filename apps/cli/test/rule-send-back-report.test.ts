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

const record = (sendBacks: RuleSendBack[]): RuleSendBackRecord => ({
  provider: "claude",
  transcriptPath: "/t.jsonl",
  checkedTo: 20,
  unchecked: { stretches: 1, bytes: 300 },
  sendBacks,
  updatedAt: "2026-12-20T09:02:00.000Z",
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
          ]),
          record([
            item("c", { ...delivered, outcome: "kept", source: "turn_judgment" }),
            item("d", { ...delivered, outcome: "broken_again" }),
          ]),
        ],
        unreadable: 1,
      },
      [],
      new Date("2026-12-20T00:00:00.000Z"),
      new Date("2026-12-20T10:00:00.000Z"),
    );
    expect(summary).toMatchObject({
      sessions: 2,
      unreadable: 1,
      states: { undelivered: 1, pending: 1, kept: 1, broken_again: 1 },
      unchecked: { stretches: 2, bytes: 600 },
    });
    expect(summary.sendBacks.map((sent) => sent.quote)).toEqual(["a", "b", "c", "d"]);
    const lines = formatSendBackSummary(summary);
    expect(lines[0]).toBe(
      "Rule send-backs (ADR-0854): 4 in 2 sessions: 1 kept after, 1 broken again after, 1 delivered with no judged words since, 1 not delivered: no tool call since.",
    );
    expect(lines[1]).toContain("1 session records could not be read; their send-backs are unknown");
    expect(lines[2]).toContain("2 stretches (600 bytes) of words were not judged");
    expect(lines[5]).toContain('rule_language (turn_judgment): "c" (kept after)');
  });

  it("counts handed work by outcome, and a judgment that never came back as unchecked (ADR-0883)", () => {
    const now = new Date("2026-12-20T10:00:00.000Z");
    const claimed = (itemId: string, claimedAt = "2026-12-20T09:00:00.000Z") => ({
      itemId,
      title: "Rust 폴더",
      createdAt: claimedAt,
      claimedAt,
    });
    const settledAt = "2026-12-20T09:00:09.000Z";
    const narrower = {
      result: "narrower" as const,
      quote: "누구나 겪는 문제예요",
      leftOut: "Rust가 아닌 저장소가 빠졌어요",
      saidAt: "2026-12-20T08:00:00.000Z",
      settledAt,
    };
    const summary = sendBackSummary(
      {
        records: [
          {
            ...record([]),
            assignments: {
              entries: [
                { ...claimed("pli_old", "2026-12-19T09:00:00.000Z"), result: "covers", settledAt },
                { ...claimed("pli_a"), result: "covers", settledAt },
                { ...claimed("pli_b"), ...narrower, deliveredAt: settledAt },
                { ...claimed("pli_c"), ...narrower },
                { ...claimed("pli_d"), result: "pending" },
                { ...claimed("pli_e", now.toISOString()), result: "pending" },
                { ...claimed("pli_f"), result: "unchecked", reason: "timeout", settledAt },
              ],
              dropped: { count: 2, through: "2026-12-18T09:00:00.000Z" },
            },
          },
        ],
        unreadable: 0,
      },
      ["pli_a", "pli_d", "pli_unseen"],
      new Date("2026-12-20T00:00:00.000Z"),
      now,
    );
    expect(summary.assignments.outcomes).toEqual({
      covers: 1,
      unrelated: 0,
      not_confirmed: 0,
      narrower: 2,
      unchecked: 2,
      pending: 1,
    });
    expect(summary.assignments.unseen).toBe(1);
    const text = formatSendBackSummary(summary).join("\n");
    expect(text).toContain("1 more handed out in the period are in no session's record");
    expect(text).toContain(
      "(ADR-0883): 6: 2 narrower (1 sent back at a tool call), 1 not narrower",
    );
    expect(text).toContain("2 older ones left the sessions' records; their outcomes are unknown.");
    expect(text).toContain('pli_c "Rust 폴더": the owner said "누구나 겪는 문제예요"');
  });

  it("says how much handed work no judgment took up is unknown when the ledger is unreadable", () => {
    const summary = sendBackSummary(
      { records: [], unreadable: 0 },
      null,
      new Date("2026-12-20T00:00:00.000Z"),
      new Date("2026-12-20T10:00:00.000Z"),
    );
    expect(summary.assignments.unseen).toBeNull();
    expect(formatSendBackSummary(summary).join("\n")).toContain(
      "The work ledger could not be read, so how much handed work no judgment took up is unknown.",
    );
  });

  it("says the records are per session when asked for one agent", () => {
    expect(formatSendBackSummary(null)).toEqual([
      "Rule send-backs are kept per session, not per agent; run without --agent to see them.",
    ]);
  });
});
