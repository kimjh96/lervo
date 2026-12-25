import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { knowledgeStoreDirectory, openKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  agentInstructionSubject,
  knowledgeRuleProfile,
  TURN_PROMISE_REQUIREMENT_ID,
} from "@lervo/repository-knowledge";
import {
  changeKnowledgeRule,
  readTurnJudgmentRecord,
  writeTurnJudgments,
  type TurnJudgmentEntry,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  itemsOfRulesInForce,
  OWNER_RULE_MAY_HAVE_ENDED,
  ownerRuleStandings,
  standingReadsWithin,
  type StandingReads,
} from "../src/ended-owner-rules.js";
import { ownerRuleRepeatPromptLines } from "../src/owner-rule-repeat-attention.js";
import type { TerminalWorkSession } from "../src/terminal-work-context.js";
import { readOwnerRuleTurnAttention } from "../src/turn-judgment-attention.js";
import { migrateRulesToStore, storeCommandRepository } from "./knowledge-store-command-fixture.js";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
let home = "";
beforeEach(async () => {
  home = await mkdtemp(resolve(tmpdir(), "lervo-ended-owner-rules-"));
  roots.push(home);
  process.env.LERVO_USER_STATE_DIRECTORY = home;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

// The fixture's checkout holds a file for rule_aaaa…, so none of these is that one.
const ENDED = `rule_${"d".repeat(24)}`;
const REPLACED = `rule_${"b".repeat(24)}`;
const KEPT = `rule_${"c".repeat(24)}`;
const JUNO = "agt_juno";
const NOW = new Date("2026-12-06T15:00:00.000Z");
const RULE_IDS = [ENDED, REPLACED, KEPT, TURN_PROMISE_REQUIREMENT_ID];

/** A turn of Juno's that broke each rule. */
const turn = (at: string): TurnJudgmentEntry => ({
  turnKey: `turn:${at}`,
  at,
  updatedAt: at,
  agentId: JUNO,
  sessionDigest: "sha256:s",
  turnDigest: `sha256:${at}`,
  provider: "claude",
  judge: null,
  status: "judged",
  rules: RULE_IDS.map((ruleId) => ({ ruleId, contentHash: "sha256:r", result: "violated" })),
  violations: RULE_IDS.map((ruleId) => ({
    ruleId,
    kind: "message",
    index: 0,
    quote: "A line.",
    judgmentDigest: "sha256:j",
    checkDigest: "sha256:c",
  })),
  transcript: null,
});

const juno: TerminalWorkSession = {
  agent: Promise.resolve({ agentId: JUNO } as Awaited<TerminalWorkSession["agent"]>),
  digest: "sha256:s",
};

/** Three turns that broke every rule, before the owner ended one rule and replaced another. */
async function repository(): Promise<string> {
  const root = await storeCommandRepository(roots, "# Rule a\n");
  await migrateRulesToStore(
    root,
    new Map([ENDED, REPLACED, KEPT].map((ruleId) => [ruleId, `# ${ruleId}\n\nKeep it.\n`])),
    home,
  );
  await writeTurnJudgments(
    root,
    ["2026-12-06T13:00:00.000Z", "2026-12-06T13:30:00.000Z", "2026-12-06T14:00:00.000Z"].map(turn),
    { now: NOW, waitMs: 1000 },
  );
  const storage = await openKnowledgeStoreStorage(root, { home });
  try {
    for (const [ruleId, ending] of [
      [ENDED, { toState: "retired", reason: "owner_said" }],
      [REPLACED, { toState: "superseded", reason: "newer_statement", supersededBy: KEPT }],
    ] as const)
      await changeKnowledgeRule(storage, {
        ruleId,
        now: NOW,
        request: { kind: "state", by: "owner", evidenceRefs: [], ...ending },
      });
  } finally {
    await storage.close();
  }
  return root;
}

const ruleItems = async (root: string) =>
  (await readOwnerRuleTurnAttention(root, NOW)).flatMap((item) =>
    item.kind === "owner_rule_violated" || item.kind === "owner_rule_repeated"
      ? [{ kind: item.kind, ruleId: item.ruleId, instruction: item.instruction }]
      : [],
  );

describe("breaks of a rule the owner ended (ADR-0744)", () => {
  it("are in no prompt and no item, while the other rules' stay and the record keeps them", async () => {
    const root = await repository();
    const lines = await ownerRuleRepeatPromptLines(root, juno, NOW);
    expect(lines).toHaveLength(2);
    expect(lines.join("\n")).toContain(`you broke owner rule ${KEPT} in 3 turns`);
    expect(lines.join("\n")).toContain("ended a turn promising work");
    expect(lines.join("\n")).not.toContain(OWNER_RULE_MAY_HAVE_ENDED);

    const items = await ruleItems(root);
    expect(items.map((item) => [item.kind, item.ruleId]).sort()).toEqual(
      [
        ["owner_rule_repeated", KEPT],
        ["owner_rule_repeated", TURN_PROMISE_REQUIREMENT_ID],
        ["owner_rule_violated", KEPT],
        ["owner_rule_violated", TURN_PROMISE_REQUIREMENT_ID],
      ].sort(),
    );
    for (const item of items) expect(item.instruction).not.toContain(OWNER_RULE_MAY_HAVE_ENDED);

    const record = await readTurnJudgmentRecord(root, NOW);
    expect(record.status).not.toBe("unreadable");
    if (record.status !== "unreadable")
      expect(record.entries[0]!.violations.map((item) => item.ruleId)).toContain(ENDED);
  });

  it("stay, each saying the rule may have ended, when the rules cannot be read", async () => {
    const root = await repository();
    await rm(knowledgeStoreDirectory("prj_knowledgecmd01", home), { recursive: true });
    const lines = await ownerRuleRepeatPromptLines(root, juno, NOW);
    expect(lines).toHaveLength(4);
    for (const line of lines)
      expect(line.endsWith(OWNER_RULE_MAY_HAVE_ENDED)).toBe(line.includes("broke owner rule"));
    const items = await ruleItems(root);
    expect(items).toHaveLength(8);
    for (const item of items)
      expect(item.instruction.endsWith(OWNER_RULE_MAY_HAVE_ENDED)).toBe(
        item.ruleId !== TURN_PROMISE_REQUIREMENT_ID,
      );
  });
});

describe("how a named rule stands", () => {
  const rules: Awaited<ReturnType<StandingReads["rules"]>> = {
    authority: "store",
    emptyHost: false,
    unreadable: [REPLACED],
    rules: [knowledgeRuleProfile(KEPT, "# Kept\n", "sha256:k")!],
  };
  const unread = async (): Promise<never> => {
    throw new Error("nothing of this source is named, so it is not read");
  };
  const standing = async (read: Partial<typeof rules>, ruleId: string) =>
    (
      await ownerRuleStandings("/unused", [ruleId], {
        rules: async () => ({ ...rules, ...read }),
        instructions: unread,
      })
    )(ruleId);

  it("ends a rule gone from the store, and guesses at none it could not read", async () => {
    expect(await standing({}, KEPT)).toBe("in_force");
    expect(await standing({}, ENDED)).toBe("ended");
    expect(await standing({}, REPLACED)).toBe("unknown");
    expect(await standing({ emptyHost: true, rules: [] }, ENDED)).toBe("unknown");
    // A rule file absent from this checkout may be in force in another.
    expect(await standing({ authority: "repository" }, ENDED)).toBe("unknown");
    expect(await standing({ authority: "repository" }, KEPT)).toBe("in_force");
  });

  it("guesses at nothing a hook's read did not give in time, a rule or an instruction", async () => {
    const own = agentInstructionSubject({
      agentId: JUNO,
      displayName: "Juno",
      instructionId: "ain_1",
      kind: "habit",
      text: "Keep it.",
    });
    const never = () => new Promise<never>(() => undefined);
    const read = { rules: async () => rules, instructions: async () => [own] };
    const states = async (reads: StandingReads) =>
      [KEPT, own.ruleId].map(
        await ownerRuleStandings("/unused", [KEPT, own.ruleId], standingReadsWithin(50, reads)),
      );
    expect(await states(read)).toEqual(["in_force", "in_force"]);
    expect(await states({ ...read, rules: never })).toEqual(["unknown", "in_force"]);
    expect(await states({ ...read, instructions: never })).toEqual(["in_force", "unknown"]);
  });

  it("reads no rules when only a promise is named", async () => {
    let reads = 0;
    const of = await ownerRuleStandings("/unused", [TURN_PROMISE_REQUIREMENT_ID], {
      rules: async () => {
        reads += 1;
        return rules;
      },
      instructions: unread,
    });
    expect(of(TURN_PROMISE_REQUIREMENT_ID)).toBe("in_force");
    expect(reads).toBe(0);
  });

  it("ends an agent's instruction the agent no longer has, and guesses at none (ADR-0852)", async () => {
    const subject = (agentId: string, instructionId: string | null, text = "Keep it.") =>
      agentInstructionSubject({ agentId, displayName: "Juno", instructionId, kind: "habit", text });
    const kept = subject(JUNO, "ain_1");
    const byDefault = subject(JUNO, null);
    const gone = subject(JUNO, "ain_2");
    const changedDefault = subject(JUNO, null, "Older words.");
    const unreadable = subject("agt_noel", "ain_3");
    const all = [kept, byDefault, gone, changedDefault, unreadable].map((item) => item.ruleId);
    const reads: (string | null)[] = [];
    const of = await ownerRuleStandings("/unused", all, {
      rules: unread,
      instructions: async (_root, agentId) => {
        reads.push(agentId);
        if (agentId !== JUNO) throw new Error("registry");
        return [kept, byDefault];
      },
    });
    // A default is named by its words here; another checkout may still give the older ones.
    expect(all.map(of)).toEqual(["in_force", "in_force", "ended", "unknown", "unknown"]);
    expect(reads.sort()).toEqual([JUNO, "agt_noel"]);
  });

  it("drops the items of ended rules alone", () => {
    const items = [KEPT, ENDED, REPLACED].map((ruleId) => ({ ruleId, instruction: "Read it." }));
    expect(
      itemsOfRulesInForce(items, (ruleId) =>
        ruleId === KEPT ? "in_force" : ruleId === ENDED ? "ended" : "unknown",
      ),
    ).toEqual([items[0], { ...items[2], instruction: `Read it. ${OWNER_RULE_MAY_HAVE_ENDED}` }]);
  });
});
