// ADR-0852, section 3: which of an agent's instructions a turn is judged against again.
import { agentInstructionSubject } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { recordedInstructions } from "../src/agent-instruction-subjects.js";

const subject = (instructionId: string) =>
  agentInstructionSubject({
    agentId: "agt_a",
    displayName: "Juno",
    instructionId,
    kind: "habit",
    text: `Keep ${instructionId}.`,
  });
const [ONE, TWO, THREE] = [subject("ain_1"), subject("ain_2"), subject("ain_3")];
const result = (ruleId: string) => ({ ruleId, contentHash: "sha256:a", result: "kept" as const });

async function judgedAgain(ruleIds: string[], also: string[] = []) {
  const reads: unknown[] = [];
  const subjects = await recordedInstructions(
    "/root",
    { agentId: "agt_a", rules: ruleIds.map(result) },
    also,
    async (root, agentId) => {
      reads.push([root, agentId]);
      return [ONE, TWO, THREE];
    },
  );
  return { ids: subjects.map((item) => item.ruleId), reads };
}

describe("the instructions a turn is judged against again", () => {
  it("are all in force when the turn recorded no rule", async () => {
    expect(await judgedAgain([])).toEqual({
      ids: [ONE.ruleId, TWO.ruleId, THREE.ruleId],
      reads: [["/root", "agt_a"]],
    });
  });

  it("are those it recorded, and those its hold named", async () => {
    expect((await judgedAgain(["rule_a", ONE.ruleId])).ids).toEqual([ONE.ruleId]);
    expect((await judgedAgain(["rule_a", ONE.ruleId], [THREE.ruleId])).ids).toEqual([
      ONE.ruleId,
      THREE.ruleId,
    ]);
    expect((await judgedAgain(["rule_a"], [THREE.ruleId])).ids).toEqual([THREE.ruleId]);
  });

  it("are none, unread, for a turn judged before instructions were", async () => {
    expect(await judgedAgain(["rule_a"], ["rule_b"])).toEqual({ ids: [], reads: [] });
  });
});
