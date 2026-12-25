// ADR-0852, section 3: every message about a break says what was broken, an owner rule or this
// agent's own instruction, and where its text is read.
import {
  agentInstructionSubject,
  TURN_PROMISE_REQUIREMENT_ID as PROMISE,
} from "@lervo/repository-knowledge";
import { ownerRuleRepeats, type TurnJudgmentEntry } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { agentInstructionLines } from "../src/knowledge-rule-instruction-lines.js";
import {
  formatRuleViolations,
  ruleViolationsReport,
} from "../src/knowledge-rule-violations-command.js";
import {
  ownerRuleRepeatedItems,
  ownerRuleRepeatedStep,
  ownerRuleRepeatPromptLine,
} from "../src/owner-rule-repeat-attention.js";
import { ownerRuleViolatedItems } from "../src/owner-rule-violated-attention.js";
import { sendBackDenial } from "../src/rule-send-back-delivery.js";
import { ownerRuleTurnStep } from "../src/turn-judgment-attention.js";
import { turnJudgmentHoldText } from "../src/turn-judgment-hold-text.js";

const RULE = "rule_c57d";
const own = (instructionId: string) =>
  agentInstructionSubject({
    agentId: "agt_juno",
    displayName: "Juno",
    instructionId,
    kind: "habit",
    text: "Keep it.",
  }).ruleId;
const [ONE, TWO] = [own("ain_1"), own("ain_2")];
const NAME = "the instruction ain_1 given to agt_juno alone";
const READ = "`lervo agent instructions list --agent agt_juno`";
const now = new Date("2026-12-06T15:00:00.000Z");

const violation = (ruleId: string, kind: "message" | "action" = "message") => ({
  ruleId,
  kind,
  index: 0,
  quote: `${kind} of ${ruleId}`,
  judgmentDigest: "sha256:j",
  checkDigest: "sha256:c",
});
const entry = (
  hour: string,
  violations: ReturnType<typeof violation>[],
  extra: Partial<TurnJudgmentEntry> = {},
): TurnJudgmentEntry => {
  const at = `2026-12-06T${hour}:00:00.000Z`;
  return {
    turnKey: `turn:${hour}`,
    at,
    updatedAt: at,
    agentId: "agt_juno",
    sessionDigest: `sha256:${hour}`,
    turnDigest: `sha256:${hour}`,
    provider: "claude",
    judge: null,
    status: "judged",
    rules: violations.map(({ ruleId }) => ({
      ruleId,
      contentHash: "sha256:r",
      result: "violated",
    })),
    violations,
    transcript: null,
    ...extra,
  };
};
const thrice = (ruleId: string) =>
  ["12", "13", "14"].map((hour) => entry(hour, [violation(ruleId)]));

describe("a break of the agent's own instruction, wherever it is told", () => {
  it("is told to the agent as its own, with the command that shows it", () => {
    const [item] = ownerRuleViolatedItems(thrice(ONE), now, [], { records: [], unreadable: 0 });
    expect(item!.instruction).toContain(`agt_juno broke ${NAME} 3 times in the last day`);
    expect(item!.instruction).toContain("goes back at the session's next tool call");
    expect(item!.instruction).toContain(`Read the instruction with ${READ}`);
    expect(item!.instruction).not.toContain("owner rule agent_instruction");
    expect(ownerRuleTurnStep(item!).recommendation).toContain(`Keep ${NAME} in the turns ahead`);
    const [rule] = ownerRuleViolatedItems(thrice(RULE), now, [], { records: [], unreadable: 0 });
    expect(rule!.instruction).toContain(`Read the rule with \`lervo knowledge rules show ${RULE}`);
    expect(rule!.instruction).not.toContain("goes back at the session's next tool call");
  });

  it("is told as a repeat, and never raised as an owner rule", () => {
    const [repeat] = ownerRuleRepeats(thrice(ONE), now);
    const line = ownerRuleRepeatPromptLine(repeat!);
    expect(line).toContain(`you broke ${NAME} in 3 turns`);
    expect(line).toContain(`Read it with ${READ}.`);
    const [item] = ownerRuleRepeatedItems(thrice(ONE), now, "store");
    const [rule] = ownerRuleRepeatedItems(thrice(RULE), now, "store");
    expect(item!.instruction).toContain(`agt_juno broke ${NAME} in 3 turns`);
    // Only an owner rule has a check of its own that a repeat raises.
    expect(rule!.instruction.length).toBeGreaterThan(
      item!.instruction.replaceAll(NAME, `owner rule ${RULE}`).replaceAll(ONE, RULE).length,
    );
    expect(ownerRuleRepeatedStep(item!).recommendation).toContain(`keeps breaking ${NAME};`);
  });

  it("denies a call by the name of what was broken, one or several", () => {
    const denial = (...ruleIds: string[]) =>
      sendBackDenial(
        ruleIds.map((ruleId) => ({
          ruleId,
          rule: "Keep it.",
          quote: "x",
        })) as unknown as Parameters<typeof sendBackDenial>[0],
        () => "in_force",
      );
    expect(denial(ONE)).toContain("break one of your own instructions. The instruction ain_1");
    expect(denial(ONE, TWO)).toContain("break 2 of your own instructions.");
    expect(denial(RULE, ONE)).toContain("break 2 owner rules and instructions of your own.");
    expect(denial(RULE)).toContain(`break an owner rule. Owner rule ${RULE}: "Keep it."`);
    expect(denial(RULE, "rule_b")).toContain("break 2 owner rules.");
  });

  it("holds a turn by the kinds of what it broke", () => {
    const text = (...ruleIds: string[]) =>
      turnJudgmentHoldText([
        {
          earlierTurnEndedAt: null,
          afterHold: false,
          violations: ruleIds.map((ruleId) => violation(ruleId, "action")),
          ruleText: new Map(),
          standing: () => "in_force",
        } as unknown as Parameters<typeof turnJudgmentHoldText>[0][number],
      ]);
    expect(text(ONE)).toContain("it broke this agent's own instructions it was given.");
    // A text that could not be found still names whose instruction it was.
    expect(text(ONE)).toContain("The instruction ain_1 given to agt_juno alone");
    expect(text(RULE)).toContain("it broke owner rules it was given.");
    expect(text(RULE, ONE, PROMISE)).toContain(
      "owner rules and this agent's own instructions and Lervo's promise requirement",
    );
  });
});

describe("an instruction's breaks in the violations report", () => {
  const report = (entries: TurnJudgmentEntry[]) =>
    ruleViolationsReport({
      entries,
      unrecorded: 0,
      since: new Date(now.getTime() - 86_400_000),
      agentId: null,
      now,
      countedRules: [],
      standing: () => "in_force",
    });
  const shown = (entries: TurnJudgmentEntry[]) =>
    report(entries).violations.map((item) => [
      item.ruleId,
      item.kind,
      item.found,
      item.held,
      item.counted,
      item.holdAwaited,
    ]);

  it("are counted and await no hold for a message, and await one for an action", () => {
    const both = [violation(ONE), violation(ONE, "action"), violation(RULE)];
    expect(shown([entry("14", both)])).toEqual([
      [ONE, "message", "first_stop", false, true, false],
      [ONE, "action", "first_stop", false, false, true],
      [RULE, "message", "first_stop", false, false, true],
    ]);
    expect(formatRuleViolations(report([entry("14", [violation(ONE)])]))).toContain(
      "(counted, not held)",
    );
  });

  it("are held for the action alone, though the hold named the instruction", () => {
    const both = [violation(ONE), violation(ONE, "action")];
    for (const heldFor of [[ONE], undefined]) {
      const named = heldFor === undefined ? {} : { heldFor };
      expect(shown([entry("14", both, { held: true, ...named })])).toEqual([
        [ONE, "message", "first_stop", false, true, false],
        [ONE, "action", "first_stop", true, false, false],
      ]);
    }
    const afterHold = {
      at: "2026-12-06T14:10:00.000Z",
      status: "judged",
      violations: both,
    } as unknown as NonNullable<TurnJudgmentEntry["afterHold"]>;
    expect(shown([entry("14", [], { held: true, heldFor: [RULE], afterHold })])).toEqual([
      [ONE, "message", "after_hold", false, true, false],
      [ONE, "action", "after_hold", false, false, true],
    ]);
    const taken = { ...afterHold, heldBy: "turn:15", heldFor: [ONE] };
    expect(shown([entry("14", [], { held: true, heldFor: [RULE], afterHold: taken })])).toEqual([
      [ONE, "message", "after_hold", false, true, false],
      [ONE, "action", "after_hold", true, false, false],
    ]);
  });
});

describe("the day report's instruction lines", () => {
  it("count per agent, and say what is not known", () => {
    const turnJudge = {
      given: 9,
      checked: 7,
      kept: 4,
      violated: 2,
      cleared: 1,
      not_judgeable: 0,
      unchecked: 3,
    };
    expect(
      agentInstructionLines({
        agents: [
          {
            agentId: "agt_juno",
            turns: 8,
            brokenTurns: 5,
            instructions: [{ instructionId: "ain_1", turnJudge }],
          },
        ],
        turnsWithoutAgent: 6,
      }),
    ).toEqual([
      "Each agent's own instructions (ADR-0852):",
      "  agt_juno: broken in 5 of 8 turns given them",
      "    ain_1: given 9 · kept 4 · violated 2 · cleared 1 · not judgeable 0 · unchecked 3",
      "  6 turns name no agent, so they were judged against no agent's instructions.",
    ]);
    // A report from before Lervo judged them never reads as none broken.
    expect(agentInstructionLines(undefined)).toEqual([
      "Each agent's own instructions (ADR-0852): not recorded when this report was written.",
    ]);
    expect(agentInstructionLines({ agents: [], turnsWithoutAgent: 0 })).toEqual([
      "Each agent's own instructions (ADR-0852): no turn was given any.",
    ]);
  });
});
