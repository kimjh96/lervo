// ADR-0875: the day report's judgment cost lines. What nothing recorded reads as unknown, never as
// a day that cost nothing.
import { describe, expect, it } from "vitest";

import { judgmentCostLines } from "../src/knowledge-rule-judgment-cost-lines.js";

const none = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };
const tokens = { inputTokens: 100, cachedInputTokens: 40, outputTokens: 5 };
const noCalls = { calls: 0, unknown: 0, tokens: none };

describe("judgmentCostLines", () => {
  it("shows each agent's calls and tokens beside all its tokens, then each turn", () => {
    expect(
      judgmentCostLines({
        calls: { status: "read", skipped: 2 },
        usage: { status: "read", afterSeq: 0, throughSeq: 9 },
        agents: [
          {
            agentId: "agt_juno",
            calls: {
              bySource: {
                line_check: { calls: 3, unknown: 1, tokens },
                turn_end: { calls: 1, unknown: 1, tokens: none },
                written_check: { calls: 2, unknown: 0, tokens },
              },
              turns: [
                {
                  turnKey: "t1",
                  at: "2026-12-22T10:00:00.000Z",
                  calls: 3,
                  unknown: 2,
                  tokens,
                },
              ],
              withoutTurn: { calls: 1, unknown: 0, tokens },
            },
            turnsWithoutRecordedCall: 2,
            usage: { sessions: 2, sessionsWithoutUsage: 1, partial: 1, tokens },
          },
        ],
      }),
    ).toEqual([
      "Judgment calls and tokens (ADR-0875), by agent:",
      "  2 lines of the recorded calls did not read.",
      "  agt_juno · line checks 3 calls, input 100 (cached 40), output 5, tokens of 1 unknown · turn ends 1 calls, tokens unknown · commits' written text 2 calls, input 100 (cached 40), output 5 · in no recorded turn 1 calls · turns whose calls are unknown 2 · all tokens input 100 (cached 40), output 5 in 2 sessions, 1 sessions unknown, 1 records partial",
      "    turn ended 2026-12-22T10:00:00.000Z · 3 calls, input 100 (cached 40), output 5, tokens of 2 unknown",
    ]);
  });

  it("says unknown where a part could not be read or nothing was recorded", () => {
    expect(judgmentCostLines(undefined)).toEqual([
      "Judgment calls and tokens (ADR-0875): not recorded when this report was written.",
    ]);
    expect(
      judgmentCostLines({
        calls: { status: "unreadable", reason: "too_large" },
        usage: { status: "unreadable", reason: "SQLITE_BUSY" },
        agents: [{ agentId: null, calls: null, turnsWithoutRecordedCall: 0, usage: null }],
      }),
    ).toEqual([
      "Judgment calls and tokens (ADR-0875), by agent:",
      "  The recorded calls could not be read: too_large.",
      "  The sessions' usage records could not be read: SQLITE_BUSY.",
      "  no agent known · calls unknown · all tokens unknown",
    ]);
    expect(
      judgmentCostLines({
        calls: { status: "absent" },
        usage: { status: "read", afterSeq: 0, throughSeq: null },
        agents: [
          {
            agentId: "agt_yuna",
            calls: { bySource: {}, turns: [], withoutTurn: noCalls },
            turnsWithoutRecordedCall: 0,
            usage: { sessions: 0, sessionsWithoutUsage: 1, partial: 0, tokens: none },
          },
        ],
      }),
    ).toEqual([
      "Judgment calls and tokens (ADR-0875), by agent:",
      "  No call was recorded on the day.",
      "  agt_yuna · no call recorded · all tokens unknown, 1 sessions unknown",
    ]);
  });
});
