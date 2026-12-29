import { describe, expect, it } from "vitest";
import type { KnowledgeDeliveryReading, KnowledgeTurnEntry } from "@lervo/adapter-contract";

import { judgeOwnerRuleTurn, type OwnerRuleTurnAsk } from "../src/owner-rule-turn-judge.js";
import { turnJudgmentEvidence } from "../src/owner-rule-turn-evidence.js";

const rule = { ruleId: "ain_1", text: "# Speak in 해요체 only" };
const entries: KnowledgeTurnEntry[] = [
  { kind: "text", text: "빌드를 확인하겠습니다.", line: 0, retold: true },
  { kind: "text", text: "빌드를 확인합니다.", line: 1 },
];
const evidence = turnJudgmentEvidence({
  reading: { turnMessages: () => entries } as unknown as KnowledgeDeliveryReading,
  transcript: { lines: ["a", "b"], starts: [0, 2], end: 4, earlierNotRead: false },
  lastMessage: null,
  executionRoot: "/repo",
  openWork: [],
  records: [],
});

describe("messages the provider retold", () => {
  it("keeps their positions beside the messages", () => {
    expect(evidence).toMatchObject({
      messages: ["빌드를 확인하겠습니다.", "빌드를 확인합니다."],
      messagesRetold: [0],
      places: { messages: [0, 2] },
    });
  });

  it("tells the independent check which of the messages it reads was retold", async () => {
    const items: unknown[] = [];
    const ask: OwnerRuleTurnAsk = async ({ stage, request }) => {
      if (stage === "check") {
        items.push(request.untrustedItem);
        return { status: "answered", value: { schemaVersion: 1, verdict: "no_violation" } };
      }
      return {
        status: "answered",
        value: {
          schemaVersion: 1,
          kept: [],
          notJudgeable: [],
          violated: [
            {
              rule: 0,
              violations: [
                { kind: "message", index: 0, quote: "확인하겠습니다" },
                { kind: "message", index: 1, quote: "확인합니다" },
              ],
            },
          ],
        },
      };
    };
    await judgeOwnerRuleTurn({ rules: [rule], evidence, ask, checks: "sequential" });
    expect(items).toEqual([
      { kind: "message", text: "빌드를 확인하겠습니다.", retold: true },
      { kind: "message", text: "빌드를 확인합니다." },
    ]);
  });
});
