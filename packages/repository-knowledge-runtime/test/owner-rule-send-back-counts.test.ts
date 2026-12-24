// ADR-0945: what both paths sent back, counted from the turn judgments and the send-back records.
import { describe, expect, it } from "vitest";

import {
  ruleSendBackCounts,
  type RuleSendBackRow,
  type SendBackAgent,
} from "../src/owner-rule-send-back-counts.js";
import {
  MAXIMUM_SEND_BACKS,
  type RuleSendBack,
  type RuleSendBackRecord,
} from "../src/owner-rule-send-back-record.js";
import { ruleSendBackSection } from "../src/owner-rule-send-back-section.js";
import { MAXIMUM_SEND_BACK_SESSIONS } from "../src/owner-rule-send-back-store.js";
import type { TurnJudgmentEntry } from "../src/owner-rule-turn-judgments.js";

const RULE = "rule_promise";
const OTHER = "rule_language";
const from = new Date("2026-12-20T00:00:00.000Z");
const to = new Date("2026-12-21T00:00:00.000Z");
const at = (time: string) => `2026-12-20T${time}:00.000Z`;

const violation = (ruleId = RULE, place?: number) => ({
  ruleId,
  kind: "message" as const,
  index: 0,
  quote: "Now the diffs.",
  ...(place === undefined ? {} : { at: place }),
  judgmentDigest: "sha256:j",
  checkDigest: "sha256:c",
});
const entry = (overrides: Partial<TurnJudgmentEntry> = {}): TurnJudgmentEntry => ({
  turnKey: "turn-1",
  at: at("09:00"),
  updatedAt: at("09:00"),
  agentId: "agt_noel",
  sessionDigest: "sha256:s",
  turnDigest: "sha256:t",
  provider: "claude",
  judge: null,
  status: "judged",
  rules: [],
  violations: [violation()],
  transcript: { path: "/t.jsonl", start: 0, end: 100 },
  ...overrides,
});
const delivered = { deliveredAt: at("09:05"), deliveredOffset: 200 };
const item = (overrides: Partial<RuleSendBack> = {}): RuleSendBack => ({
  id: "rsb_1",
  source: "turn_judgment",
  ruleId: RULE,
  rule: "Record each promise.",
  quote: "Later I will.",
  path: "/t.jsonl",
  range: { start: 0, end: 100 },
  foundAt: at("09:01"),
  outcome: "pending",
  ...overrides,
});
const record = (sendBacks: RuleSendBack[]): RuleSendBackRecord => ({
  provider: "claude",
  transcriptPath: "/t.jsonl",
  checkedTo: 0,
  unchecked: { stretches: 0, bytes: 0 },
  sendBacks,
  updatedAt: at("10:00"),
});
const read = (sendBacks: RuleSendBack[]) => ({ records: [record(sendBacks)], unreadable: 0 });
const NOTHING = { records: [], unreadable: 0 };
const noel: SendBackAgent = { status: "known", agentId: "agt_noel" };
const rowOf = (rows: RuleSendBackRow[], agent: SendBackAgent = noel, ruleId = RULE) =>
  rows.find((row) => row.ruleId === ruleId && JSON.stringify(row.agent) === JSON.stringify(agent));

describe("ruleSendBackCounts at the next tool call", () => {
  it("counts each delivered break by what followed, and an undelivered one apart", () => {
    const { rows } = ruleSendBackCounts(
      read([
        item({ ...delivered, outcome: "kept" }),
        item({ ...delivered, outcome: "kept" }),
        item({ ...delivered, outcome: "kept" }),
        item({ ...delivered, outcome: "broken_again" }),
        item({ ...delivered, outcome: "broken_again" }),
        item({ ...delivered }),
        item({ foundAt: at("09:30"), quote: "The newest." }),
        item({}),
      ]),
      [entry()],
      { from, to },
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      agent: noel,
      held: { sentBack: 0, putRight: 0, brokenAgain: 0, notKnown: 0 },
      nextCall: { sentBack: 6, putRight: 3, brokenAgain: 2, notKnown: 1, undelivered: 2 },
      newestQuote: "The newest.",
    });
    expect(rows[0]!.foundAt.at(-1)).toBe(at("09:30"));
  });

  it("names the agent by the turn, then by the one agent of the transcript, else as unknown", () => {
    const entries = [
      entry({ violations: [] }),
      entry({ turnKey: "turn-2", agentId: "agt_sena", violations: [] }),
      entry({
        turnKey: "turn-3",
        agentId: null,
        violations: [],
        transcript: { path: "/own.jsonl", start: 0, end: 1 },
      }),
    ];
    const { rows } = ruleSendBackCounts(
      read([
        item({ turn: { key: "turn-2", part: "turn" } }),
        // Two agents share this transcript, so its path alone names none.
        item({ turn: { key: "gone", part: "turn" } }),
        item({ path: "/own.jsonl" }),
        item({ path: "/elsewhere.jsonl" }),
        item({ path: null }),
      ]),
      entries,
      { from, to },
    );
    const undelivered = (agent: SendBackAgent) => rowOf(rows, agent)?.nextCall.undelivered;
    expect(undelivered({ status: "known", agentId: "agt_sena" })).toBe(1);
    expect(undelivered({ status: "known", agentId: null })).toBe(1);
    expect(undelivered({ status: "unknown" })).toBe(3);
    expect(rowOf(rows)).toBeUndefined();
  });

  it("tells a break only the line check found from one a turn judgment confirmed too", () => {
    const { rows } = ruleSendBackCounts(
      read([
        item({ source: "line_check", at: 10 }),
        item({ source: "line_check", at: 150 }),
        item({ source: "line_check", at: 11 }),
        item({ source: "line_check", at: 10, path: "/other.jsonl" }),
        item({ source: "line_check" }),
        item({ source: "turn_judgment", at: 12 }),
      ]),
      [
        entry({
          violations: [violation(RULE, 10), violation(OTHER, 11)],
          afterHold: {
            status: "judged",
            violations: [violation(RULE, 150)],
            transcript: { path: "/t.jsonl", start: 100, end: 200 },
          },
        }),
        entry({ turnKey: "turn-2", transcript: { path: "/other.jsonl", start: 0, end: 5 } }),
      ],
      { from, to },
    );
    expect(rowOf(rows)!.nextCall).toMatchObject({ undelivered: 6, foundOnlyByLineCheck: 3 });
  });
});

describe("ruleSendBackCounts at a held Stop", () => {
  const held = (key: string, afterHold?: TurnJudgmentEntry["afterHold"]) =>
    entry({
      turnKey: key,
      held: true,
      ...(afterHold === undefined ? {} : { afterHold }),
    });

  it("counts each held turn by what its correction did, unfinished judgments included", () => {
    const { rows } = ruleSendBackCounts(
      NOTHING,
      [
        held("a", { status: "judged", violations: [] }),
        held("b", { status: "judged", violations: [violation(OTHER)] }),
        held("c", { status: "judged", violations: [] }),
        held("d", { status: "judged", violations: [violation()] }),
        // Unfinished, and it had confirmed the rule broken again.
        held("e", { status: "unchecked", reason: "check_unfinished", violations: [violation()] }),
        held("f", { status: "unchecked", reason: "budget", violations: [] }),
        held("g"),
        held("h"),
        held("i"),
        entry({ turnKey: "not-held" }),
      ],
      { from, to },
    );
    expect(rowOf(rows)!.held).toEqual({ sentBack: 9, putRight: 3, brokenAgain: 2, notKnown: 4 });
  });

  it("counts no hold for a rule whose break went back at a tool call instead", () => {
    const entries = [
      entry({ held: true, violations: [violation(RULE, 10), violation(OTHER, 20)] }),
    ];
    const rows = (sendBacks: RuleSendBack[]) =>
      ruleSendBackCounts(read(sendBacks), entries, { from, to }).rows;
    // The hold named RULE; OTHER, which no Stop holds, was recorded on the same turn's words.
    const sent = rows([item({ ruleId: OTHER, at: 20, turn: { key: "turn-1", part: "turn" } })]);
    expect(rowOf(sent)!.held.sentBack).toBe(1);
    expect(rowOf(sent, noel, OTHER)).toMatchObject({
      held: { sentBack: 0 },
      nextCall: { undelivered: 1 },
    });
    // What the turn wrote after the hold is another break.
    const after = rows([
      item({ ruleId: OTHER, at: 150, turn: { key: "turn-1", part: "after_hold" } }),
    ]);
    expect(rowOf(after, noel, OTHER)!.held.sentBack).toBe(1);
  });

  it("counts the hold unless the line check had carried the break when the turn ended", () => {
    const entries = [entry({ held: true, violations: [violation(RULE, 10)] })];
    const heldCount = (sendBack: RuleSendBack) =>
      rowOf(ruleSendBackCounts(read([sendBack]), entries, { from, to }).rows)!.held.sentBack;
    const line = (fields: Partial<RuleSendBack>) => item({ source: "line_check", ...fields });
    // The same words, found before the Stop at 09:00, and only after it.
    expect(heldCount(line({ at: 10, foundAt: at("08:59") }))).toBe(0);
    expect(heldCount(line({ at: 10, foundAt: at("09:01") }))).toBe(1);
    // Earlier words, whose delivery after place 10 told the agent of the rule before the Stop.
    const earlier = { at: 5, foundAt: at("08:50"), deliveredOffset: 50 };
    expect(heldCount(line({ ...earlier, deliveredAt: at("08:58") }))).toBe(0);
    expect(heldCount(line({ ...earlier, deliveredAt: at("09:02") }))).toBe(1);
  });

  it("reads the time of the hold from the turn that held an earlier one", () => {
    const entries = [
      entry({ held: true, heldBy: "turn-2", violations: [violation(RULE, 10)] }),
      entry({ turnKey: "turn-2", at: at("09:30"), held: true, violations: [] }),
    ];
    const found = item({ source: "line_check", at: 10, foundAt: at("09:10") });
    const { rows } = ruleSendBackCounts(read([found]), entries, { from, to });
    expect(rowOf(rows)!.held.sentBack).toBe(0);
  });

  it("counts no hold of a rule that never holds a turn", () => {
    const entries = [entry({ held: true, violations: [violation(), violation(OTHER)] })];
    const { rows } = ruleSendBackCounts(NOTHING, entries, { from, to }, new Set([OTHER]));
    expect(rows.map((row) => row.ruleId)).toEqual([RULE]);
  });
});

describe("the period and the bounds of ruleSendBackCounts", () => {
  it("counts from the first moment through the last, by when each break was found", () => {
    const sendBacks = [
      item({ foundAt: "2026-12-19T23:59:59.999Z" }),
      item({ foundAt: "2026-12-20T00:00:00.000Z" }),
      item({ foundAt: "2026-12-20T23:59:59.999Z" }),
      item({ foundAt: "2026-12-21T00:00:00.000Z" }),
    ];
    const entries = ["2026-12-19T23:59:59.999Z", from.toISOString(), to.toISOString()].map(
      (time, index) => entry({ turnKey: `turn-${index}`, at: time, held: true }),
    );
    const day = ruleSendBackCounts(read(sendBacks), entries, { from, to }).rows[0]!;
    expect([day.nextCall.undelivered, day.held.sentBack]).toEqual([2, 1]);
    const open = ruleSendBackCounts(read(sendBacks), entries, { from }).rows[0]!;
    expect([open.nextCall.undelivered, open.held.sentBack]).toEqual([3, 2]);
  });

  it("says when a bound on the records may have dropped send-backs of the period", () => {
    const full = (oldest: string) =>
      Array.from({ length: MAXIMUM_SEND_BACKS }, () => item({ foundAt: oldest }));
    const cut = (input: Parameters<typeof ruleSendBackCounts>[0]) =>
      ruleSendBackCounts(input, [], { from, to }).mayBeCut;
    expect(cut(read(full(at("00:01"))))).toBe(true);
    // Its oldest one is from before the day, so all of the day's are still there.
    expect(cut(read(full("2026-12-19T12:00:00.000Z")))).toBe(false);
    expect(cut(read(full(at("00:01")).slice(1)))).toBe(false);
    const sessions = (records: number, unreadable: number) => ({
      records: Array.from({ length: records }, () => record([])),
      unreadable,
    });
    expect(cut(sessions(MAXIMUM_SEND_BACK_SESSIONS - 1, 1))).toBe(true);
    expect(cut(sessions(MAXIMUM_SEND_BACK_SESSIONS - 2, 1))).toBe(false);
    expect(ruleSendBackCounts(sessions(1, 7), [], { from }).unreadable).toBe(7);
  });
});

describe("ruleSendBackSection", () => {
  it("adds every agent's counts per rule, those of an unknown agent too", async () => {
    const since: Date[] = [];
    const section = await ruleSendBackSection({
      day: "2026-12-20",
      entries: [
        entry({ held: true }),
        entry({ turnKey: "turn-2", agentId: "agt_sena", held: true, transcript: null }),
      ],
      read: async (start) => {
        since.push(start);
        return {
          ...read([
            item({ ...delivered, outcome: "kept" }),
            item({ ...delivered, path: "/unknown.jsonl" }),
            item({ ...delivered, foundAt: to.toISOString() }),
            item({ ruleId: OTHER }),
          ]),
          unreadable: 3,
        };
      },
    });
    expect(since).toEqual([from]);
    expect(section).toMatchObject({
      status: "read",
      unreadable: 3,
      mayBeCut: false,
      rules: [
        { ruleId: OTHER, nextCall: { sentBack: 0, undelivered: 1 } },
        {
          ruleId: RULE,
          held: { sentBack: 2, notKnown: 2 },
          nextCall: { sentBack: 2, putRight: 1, notKnown: 1, undelivered: 0 },
        },
      ],
    });
  });

  it("names the code when the records cannot be read, never a day that sent nothing back", async () => {
    const read = async () => {
      throw Object.assign(new Error("denied"), { code: "EACCES" });
    };
    expect(await ruleSendBackSection({ day: "2026-12-20", entries: [], read })).toEqual({
      status: "unreadable",
      reason: "EACCES",
    });
  });
});
