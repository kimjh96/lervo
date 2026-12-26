// ADR-0852, section 3: a judge call carries the agent's own instructions beside the owner rules, at
// a turn's first `Stop` and at its second; one that breaks an instruction names it as its source.
import { afterEach, describe, expect, it, vi } from "vitest";

import { agentInstructionSubject } from "@lervo/repository-knowledge";
import { readSendBackRecord, type OwnerRuleTurnAsk } from "@lervo/repository-knowledge-runtime";

import { turnJudgmentAtReenteredStop } from "../src/turn-judgment-after-hold.js";
import type { AgentInstructionsPort } from "../src/turn-judgment-instructions.js";
import { turnJudgmentAtStop } from "../src/turn-judgment-stop.js";

import { assistant, record, removeRoots, RULE, setUp } from "./turn-judgment-fixture.js";

afterEach(removeRoots);

const OWN = agentInstructionSubject({
  agentId: "agt_noel",
  displayName: "Noel",
  instructionId: "ain_1",
  kind: "habit",
  text: "Never leave a TODO marker.",
});
const command = (id: string, text: string) =>
  JSON.stringify({
    type: "assistant",
    message: {
      id,
      model: "m",
      content: [{ type: "tool_use", id: `t-${id}`, name: "Bash", input: { command: text } }],
    },
  });

interface Judged {
  untrustedRules: { position: number; text: string }[];
  untrustedTurn: Record<"messages" | "actions", { position: number; text: string }[]>;
}

/** A message without Korean breaks RULE; a message or an action with a TODO marker breaks OWN. */
function judge(given: string[][]): OwnerRuleTurnAsk {
  return async ({ stage, request }) => {
    if (stage === "check")
      return { status: "answered", value: { schemaVersion: 1, verdict: "violation" } };
    const { untrustedRules, untrustedTurn } = request as unknown as Judged;
    given.push(untrustedRules.map((rule) => rule.text));
    const answers = untrustedRules.map((rule) => ({
      rule: rule.position,
      violations:
        rule.text === OWN.text
          ? (["message", "action"] as const).flatMap((kind) =>
              untrustedTurn[`${kind}s`]
                .filter((item) => item.text.includes("TODO"))
                .map((item) => ({ kind, index: item.position, quote: "TODO" })),
            )
          : untrustedTurn.messages
              .filter((item) => !/[가-힣]/u.test(item.text))
              .map((item) => ({ kind: "message", index: item.position, quote: item.text })),
    }));
    return {
      status: "answered",
      value: {
        schemaVersion: 1,
        kept: answers.filter((answer) => answer.violations.length === 0).map(({ rule }) => rule),
        notJudgeable: [],
        violated: answers.filter((answer) => answer.violations.length > 0),
      },
    };
  };
}

async function turn(lines: string[], instructions: AgentInstructionsPort = async () => [OWN]) {
  const given: string[][] = [];
  const read = vi.fn(instructions);
  const set = await setUp({ lines, ask: judge(given), instructions: read });
  return { ...set, given, read };
}
const session = { provider: "claude" as const, providerSessionId: "session-1" };

describe("the agent's own instructions at a turn's end (ADR-0852, section 3)", () => {
  it("go to the judge in the rules' own call, and the verdict names which was broken", async () => {
    const { root, input, ports, given, read } = await turn([assistant("m1", "TODO를 남겼어요.")]);
    // The message is already shown, so its break never holds the turn; it goes back at a tool call.
    expect(await turnJudgmentAtStop(input, ports)).toBeNull();
    expect(read.mock.calls).toEqual([[root, "agt_noel"]]);
    expect(given).toEqual([[RULE.text, OWN.text]]);
    const [entry] = await record(root);
    expect(entry).toMatchObject({
      status: "judged",
      rules: [
        { ruleId: RULE.ruleId, result: "kept" },
        { ruleId: OWN.ruleId, contentHash: OWN.contentHash, result: "violated" },
      ],
      violations: [{ ruleId: OWN.ruleId, kind: "message", quote: "TODO" }],
    });
    expect(entry!.held).not.toBe(true);
    expect((await readSendBackRecord(root, session))?.sendBacks).toMatchObject([
      { ruleId: OWN.ruleId, quote: "TODO", outcome: "pending" },
    ]);
  });

  it("hold the turn when an action broke one, with its text, and are judged again after", async () => {
    const { root, input, ports, given, read, transcript, closeMarker } = await turn([
      command("a1", "echo TODO > notes.md"),
      assistant("m1", "적었어요."),
    ]);
    const reason = await turnJudgmentAtStop(input, ports);
    expect(reason).toContain("it broke this agent's own instructions it was given");
    expect(reason).toContain(OWN.text);
    expect((await record(root))[0]).toMatchObject({ held: true, heldFor: [OWN.ruleId] });

    closeMarker();
    transcript.lines.push(command("a2", "echo done > notes.md"), assistant("m2", "지웠어요."));
    await turnJudgmentAtReenteredStop(input, ports);
    expect(given.at(-1)).toContain(OWN.text);
    expect(given).toHaveLength(2);
    expect(read.mock.calls.map(([, agentId]) => agentId)).toEqual(["agt_noel", "agt_noel"]);
    expect((await record(root))[0]!.afterHold).toMatchObject({ status: "judged", violations: [] });
  });

  it("leave the turn unchecked, never judged by the rules alone, when they cannot be read", async () => {
    const unreadable: AgentInstructionsPort = async () => {
      throw new Error("registry");
    };
    const first = await turn([assistant("m1", "Now the diffs.")], unreadable);
    expect(await turnJudgmentAtStop(first.input, first.ports)).toBeNull();
    expect(first.given).toEqual([]);
    expect((await record(first.root))[0]).toMatchObject({
      status: "unchecked",
      reason: "rules_unreadable",
    });

    let reads = 0;
    const second = await turn([assistant("m1", "Now the diffs.")], async (...from) =>
      (reads += 1) === 1 ? [OWN] : unreadable(...from),
    );
    expect(await turnJudgmentAtStop(second.input, second.ports)).not.toBeNull();
    second.closeMarker();
    second.transcript.lines.push(assistant("m2", "확인했어요."));
    await turnJudgmentAtReenteredStop(second.input, second.ports);
    expect(reads).toBe(2);
    expect(second.given).toHaveLength(1);
    expect((await record(second.root))[0]!.afterHold).toMatchObject({
      status: "unchecked",
      reason: "rules_unreadable",
    });
  });

  it("are read for no agent when the session's is not known, which leaves the owner rules", async () => {
    const { input, ports, given, read } = await turn(
      [assistant("m1", "확인했어요.")],
      async (_root, agentId) => (agentId === null ? [] : [OWN]),
    );
    await turnJudgmentAtStop(input, { ...ports, agent: async () => ({ status: "none" }) });
    expect(read.mock.calls.map(([, agentId]) => agentId)).toEqual([null]);
    expect(given).toEqual([[RULE.text]]);
  });
});
