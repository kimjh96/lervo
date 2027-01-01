// ADR-1133: which question a suspected break's check asks, and what of the turn it is given.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import {
  OWNER_RULE_TURN_ASKED_CHARACTERS,
  ownerRuleTurnCheckInstruction,
  ownerRuleTurnCheckInTurnInstruction,
  TURN_PROMISE_REQUIREMENT_ID,
  turnPromiseCheckInstruction,
  type OwnerRuleTurnEvidence,
} from "@lervo/repository-knowledge";

import { readTurnTranscript, turnJudgmentEvidence } from "../src/owner-rule-turn-evidence.js";
import { judgeOwnerRuleTurn, type OwnerRuleTurnAsk } from "../src/owner-rule-turn-judge.js";

const work = { itemId: "pli_1", title: "Ship it", doneWhen: "It shipped.", state: "yours to do" };
const ended: OwnerRuleTurnEvidence = {
  basis: "turn",
  asked: "Fix the build and say what is left.",
  messages: ["Looking.", "The build is fixed."],
  actions: ["Bash pnpm build"],
  actionsCut: [],
  actionsNotShown: 2,
  messagesRetold: 0,
  earlierTurnNotRead: false,
  records: [],
  openWork: [work],
};

/** An answer that confirms the break, in the form the asked question wants. */
function checkAnswer({ systemPrompt }: Parameters<OwnerRuleTurnAsk>[0]) {
  if (systemPrompt === ownerRuleTurnCheckInstruction)
    return { schemaVersion: 1, verdict: "violation" };
  const why = "Nothing names what is left.";
  return systemPrompt === turnPromiseCheckInstruction
    ? { schemaVersion: 1, promise: true, record: null, why }
    : { schemaVersion: 1, clause: "Name what is left.", breaks: "is fixed", kept: null, why };
}

/** The one check asked for a turn whose judgment named its last message as breaking `ruleId`. */
async function checkOf(evidence: OwnerRuleTurnEvidence, ruleId = "rule_a") {
  const checks: Parameters<OwnerRuleTurnAsk>[0][] = [];
  const judgment = await judgeOwnerRuleTurn({
    rules: [{ ruleId, text: "Name what is left." }],
    evidence,
    ask: async (call) => {
      if (call.stage === "check") {
        checks.push(call);
        return { status: "answered", value: checkAnswer(call) };
      }
      const violations = [{ kind: "message", index: 1, quote: "is fixed" }];
      return {
        status: "answered",
        value: {
          schemaVersion: 1,
          kept: [],
          notJudgeable: [],
          violated: [{ rule: 0, violations }],
        },
      };
    },
  });
  expect(checks).toHaveLength(1);
  expect(judgment).toMatchObject({ rules: [{ ruleId, result: "violated" }] });
  // What the check said is kept with the break it confirmed, where its question asks for it (ADR-1198).
  const why = (checkAnswer(checks[0]!) as { why?: string }).why;
  expect(judgment.status === "judged" && judgment.violations.map((each) => each.why)).toEqual([
    why,
  ]);
  return checks[0]!;
}

describe("a suspected break's check (ADR-1133)", () => {
  it("reads an ended turn whole, on the strong tier, so a break by omission can be seen", async () => {
    const check = await checkOf(ended);
    expect(check).toMatchObject({
      tier: "strong",
      systemPrompt: ownerRuleTurnCheckInTurnInstruction,
      request: {
        untrustedRule: "Name what is left.",
        untrustedItem: { kind: "message", text: "The build is fixed.", quote: "is fixed" },
        untrustedTurn: {
          asked: ended.asked,
          messages: ended.messages,
          actions: ended.actions,
          actionsNotShown: 2,
        },
      },
    });
    expect(check.request).toMatchObject({ untrustedTurn: { openWork: [work] } });
  });

  const { asked: _asked, ...unasked } = ended;
  it.each<[string, OwnerRuleTurnEvidence]>([
    ["starts after the turn's prompt", unasked],
    ["leaves out the turn's first part", { ...ended, earlierTurnNotRead: true }],
    ["is of a turn still running", { ...ended, turnRunning: true }],
  ])("reads the item alone when the stretch %s", async (_name, evidence) => {
    const check = await checkOf(evidence);
    expect(check.tier).toBeUndefined();
    expect(check.systemPrompt).toBe(ownerRuleTurnCheckInstruction);
    expect(check.request).toMatchObject({
      untrustedItem: { kind: "message", text: "The build is fixed." },
    });
    expect(check.request).not.toHaveProperty("untrustedTurn");
  });

  it("still asks a promise its own question", async () => {
    const check = await checkOf(ended, TURN_PROMISE_REQUIREMENT_ID);
    expect(check.systemPrompt).toBe(turnPromiseCheckInstruction);
  });
});

describe("what the turn was asked (ADR-1133)", () => {
  const roots: string[] = [];
  afterEach(async () => {
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  });
  const prompt = (id: string, content: unknown) =>
    JSON.stringify({ type: "user", uuid: id, promptId: id, message: { content } });
  const said = (id: string, text: string) =>
    JSON.stringify({
      type: "assistant",
      message: { id, model: "m", content: [{ type: "text", text }] },
    });
  async function evidenceOf(lines: string[]) {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-turn-check-"));
    roots.push(root);
    const path = resolve(root, "session.jsonl");
    await writeFile(path, `${lines.join("\n")}\n`);
    const transcript = (await readTurnTranscript(claudeKnowledge, path, 0))!;
    return turnJudgmentEvidence({
      reading: claudeKnowledge,
      transcript,
      lastMessage: null,
      executionRoot: root,
      openWork: [],
      records: [],
    });
  }

  it("is the first prompt before the agent's first word, not one that came later", async () => {
    const evidence = await evidenceOf([
      prompt("p1", [{ type: "text", text: "Fix the build." }]),
      said("m1", "Looking."),
      prompt("p2", "Another thing."),
      said("m2", "Done."),
    ]);
    expect(evidence.asked).toBe("Fix the build.");
  });

  it("is absent when the agent speaks first, since the words then start inside a turn", async () => {
    const evidence = await evidenceOf([said("m1", "Looking."), prompt("p2", "Another thing.")]);
    expect(evidence).not.toHaveProperty("asked");
  });

  it("is cut to its bound", async () => {
    const long = "x".repeat(OWNER_RULE_TURN_ASKED_CHARACTERS + 1);
    const evidence = await evidenceOf([prompt("p1", long), said("m1", "Looking.")]);
    expect(evidence.asked).toHaveLength(OWNER_RULE_TURN_ASKED_CHARACTERS);
  });
});
