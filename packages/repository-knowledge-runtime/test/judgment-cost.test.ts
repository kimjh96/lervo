// ADR-0875: which agent and turn each judgment call counts under, and what stays unknown: a call
// without tokens, a turn whose calls were not recorded, and a session without a usage record.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { sha256 } from "@lervo/repository-knowledge";
import { describe, expect, it, vi } from "vitest";

import { recordJudgmentCallStart, type JudgmentCall } from "../src/judgment-call-record.js";
import { judgmentCostByAgent } from "../src/judgment-cost.js";
import { judgmentCostSection } from "../src/judgment-cost-section.js";
import type { TurnJudgmentEntry } from "../src/owner-rule-turn-judgments.js";
import { scanSessionUsage } from "../src/session-usage-reads.js";

const day = "2026-12-22";
const none = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };
const tokens = { inputTokens: 100, cachedInputTokens: 40, outputTokens: 5 };

const entry = (
  turnKey: string,
  session: string,
  agentId: string | null,
  extra: object = {},
): TurnJudgmentEntry =>
  ({
    turnKey,
    at: `${day}T10:00:00.000Z`,
    agentId,
    sessionDigest: sha256(session),
    session: { id: session, conversationId: null },
    provider: "claude",
    judge: { provider: "claude", model: "haiku" },
    status: "judged",
    rules: [{ ruleId: "rule_a" }],
    transcript: { path: "/t", start: 0, end: 100 },
    ...extra,
  }) as unknown as TurnJudgmentEntry;

const call = (id: string, session: string, extra: Partial<JudgmentCall> = {}): JudgmentCall => ({
  id,
  at: `${day}T09:59:00.000Z`,
  source: "line_check",
  stage: "judge",
  provider: "claude",
  model: "haiku",
  sessionDigest: sha256(session),
  turnKey: null,
  wordsEnd: 50,
  end: { status: "answered", tokens },
  ...extra,
});
const usage = (session: string, partial = 0) => ({
  sessionDigest: sha256(`claude\0${session}`),
  tokens: { inputTokens: 9000, cachedInputTokens: 8000, outputTokens: 70 },
  partial,
});

describe("judgmentCostByAgent", () => {
  it("counts line checks in the turn whose words they end in, beside its turn-end calls", () => {
    const [juno] = judgmentCostByAgent({
      day,
      entries: [
        entry("t1", "s1", "agt_juno"),
        entry("t2", "s1", "agt_juno", {
          at: `${day}T11:00:00.000Z`,
          transcript: { path: "/t", start: 100, end: 200 },
          afterHold: { transcript: { path: "/t", start: 200, end: 260 } },
        }),
      ],
      calls: [
        call("a", "s1", { wordsEnd: 100 }),
        call("b", "s1", { wordsEnd: 101 }),
        call("c", "s1", { wordsEnd: 250, end: null }),
        call("d", "s1", { source: "turn_end", turnKey: "t2", wordsEnd: null }),
        call("e", "s1", { wordsEnd: 900 }),
      ],
      usage: [usage("s1", 1)],
    });
    expect(juno).toEqual({
      agentId: "agt_juno",
      calls: {
        bySource: {
          line_check: {
            calls: 4,
            unknown: 1,
            tokens: { inputTokens: 300, cachedInputTokens: 120, outputTokens: 15 },
          },
          turn_end: { calls: 1, unknown: 0, tokens },
        },
        turns: [
          { turnKey: "t1", at: `${day}T10:00:00.000Z`, calls: 1, unknown: 0, tokens },
          {
            turnKey: "t2",
            at: `${day}T11:00:00.000Z`,
            calls: 3,
            unknown: 1,
            tokens: { inputTokens: 200, cachedInputTokens: 80, outputTokens: 10 },
          },
        ],
        withoutTurn: { calls: 1, unknown: 0, tokens },
      },
      // t1 was judged at its end, and no call of it was recorded.
      turnsWithoutRecordedCall: 1,
      usage: {
        sessions: 1,
        sessionsWithoutUsage: 0,
        partial: 1,
        tokens: { inputTokens: 9000, cachedInputTokens: 8000, outputTokens: 70 },
      },
    });
  });

  it("counts a check of a commit under its source alone, for it is of no turn (ADR-0968)", () => {
    const [juno] = judgmentCostByAgent({
      day,
      entries: [entry("t1", "s1", "agt_juno")],
      calls: [call("a", "s1", { source: "written_check", model: "sonnet", wordsEnd: null })],
      usage: [],
    });
    expect(juno!.calls).toEqual({
      bySource: { written_check: { calls: 1, unknown: 0, tokens } },
      turns: [],
      withoutTurn: { calls: 0, unknown: 0, tokens: none },
    });
  });

  it("leaves out a call that was never made, and still knows its turn's calls", () => {
    const [juno] = judgmentCostByAgent({
      day,
      entries: [entry("t1", "s1", "agt_juno", { status: "unavailable", reason: "timeout" })],
      calls: [
        call("a", "s1", {
          source: "turn_end",
          turnKey: "t1",
          end: { status: "not_called", tokens: null },
        }),
      ],
      usage: [],
    });
    expect(juno).toMatchObject({
      calls: { bySource: {}, turns: [] },
      turnsWithoutRecordedCall: 0,
      usage: { sessions: 0, sessionsWithoutUsage: 1, tokens: none },
    });
  });

  it("does not claim a call was missed where the entry shows none or the resident judged again", () => {
    const [juno] = judgmentCostByAgent({
      day,
      entries: [
        entry("t1", "s1", "agt_juno", { rules: [] }),
        entry("t2", "s1", "agt_juno", { residentJudgeCalls: 2 }),
        entry("t3", "s1", "agt_juno", { at: "2026-12-23T00:00:00.000Z" }),
      ],
      calls: [],
      usage: null,
    });
    expect(juno).toMatchObject({ turnsWithoutRecordedCall: 0, usage: null });
  });

  it("names unread calls as null, and puts the sessions of no known agent last", () => {
    const rows = judgmentCostByAgent({
      day,
      entries: [entry("t1", "s1", null), entry("t2", "s2", "agt_yuna")],
      calls: null,
      usage: [usage("s2"), usage("unjudged")],
    });
    expect(rows).toMatchObject([
      { agentId: "agt_yuna", calls: null, turnsWithoutRecordedCall: 1, usage: { sessions: 1 } },
      { agentId: null, calls: null, usage: { sessions: 1, sessionsWithoutUsage: 1 } },
    ]);
  });
});

describe("scanSessionUsage", () => {
  const event = (seq: number, occurredAt: string, payload: object) => ({
    seq,
    occurredAt,
    payload,
  });
  const hosted = (session: string, extra: object = {}) => ({
    hostedSession: { providerSessionDigest: session },
    status: "complete",
    usage: tokens,
    ...extra,
  });
  it("sums each hosted session's records of the window, across pages", () => {
    const events = [
      event(1, "2026-12-21T23:59:59.999Z", hosted("s1")),
      event(2, `${day}T00:00:00.000Z`, hosted("s1")),
      event(3, `${day}T12:00:00.000Z`, hosted("s1", { status: "partial" })),
      // The resident's own work, and a record with no usage.
      event(4, `${day}T12:00:00.000Z`, { status: "complete", usage: tokens }),
      event(5, `${day}T12:00:00.000Z`, hosted("s2", { usage: null })),
      ...Array.from({ length: 1000 }, (_, at) =>
        event(6 + at, `${day}T13:00:00.000Z`, hosted("s3")),
      ),
      event(1006, "2026-12-23T00:00:00.000Z", hosted("s1")),
    ];
    const list = vi.fn((filter: { afterSeq: number; limit: number }) =>
      events.filter((item) => item.seq > filter.afterSeq).slice(0, filter.limit),
    );
    const scan = scanSessionUsage({ events: { list } } as never, {
      from: `${day}T00:00:00.000Z`,
      to: "2026-12-23T00:00:00.000Z",
      afterSeq: 0,
    });
    expect(list).toHaveBeenCalledTimes(2);
    expect(scan).toEqual({
      afterSeq: 0,
      throughSeq: 1006,
      sessions: [
        {
          sessionDigest: "s1",
          partial: 1,
          tokens: { inputTokens: 200, cachedInputTokens: 80, outputTokens: 10 },
        },
        {
          sessionDigest: "s3",
          partial: 0,
          tokens: { inputTokens: 100_000, cachedInputTokens: 40_000, outputTokens: 5000 },
        },
      ],
    });
  });
});

describe("judgmentCostSection", () => {
  it("starts the usage scan after an earlier report's, and names a part it could not read", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-judgment-cost-"));
    try {
      const { end: _end, ...start } = call("a", "s1");
      await recordJudgmentCallStart(root, start);
      const windows: object[] = [];
      const section = await judgmentCostSection({
        root,
        day,
        entries: [entry("t1", "s1", "agt_juno")],
        earlierReport: async (earlier) =>
          earlier === "2026-12-20"
            ? {
                readAt: "2026-12-21T00:30:00.000Z",
                judgmentCost: {
                  calls: { status: "absent" },
                  usage: { status: "read", afterSeq: 0, throughSeq: 40 },
                  agents: [],
                },
              }
            : null,
        scan: async (window) => {
          windows.push(window);
          throw Object.assign(new Error("/a/path"), { code: "SQLITE_BUSY" });
        },
      });
      expect(windows).toEqual([
        { from: `${day}T00:00:00.000Z`, to: "2026-12-23T00:00:00.000Z", afterSeq: 40 },
      ]);
      expect(section).toMatchObject({
        calls: { status: "read", skipped: 0 },
        usage: { status: "unreadable", reason: "SQLITE_BUSY" },
        agents: [
          {
            agentId: "agt_juno",
            calls: { bySource: { line_check: { calls: 1, unknown: 1 } } },
            usage: null,
          },
        ],
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
