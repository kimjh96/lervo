// ADR-0770: the violations command and the attention read take the counted rules from the rule
// set, and every read settles before they answer, so a refusal leaves no rule set build writing.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { sha256 } from "@lervo/repository-knowledge";
import {
  TURN_JUDGMENT_RECORD_PATH,
  writeTurnJudgments,
  type TurnJudgmentEntry,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runKnowledgeRuleViolations } from "../src/knowledge-rule-violations-command.js";
import { settledReads } from "../src/settled-reads.js";
import { ownerRuleTurnStep, readOwnerRuleTurnAttention } from "../src/turn-judgment-attention.js";
import { storeCommandIo as io, storeCommandRepository } from "./knowledge-store-command-fixture.js";

const LANGUAGE_RULE = "rule_c57d6e8be3fe72776cb83c26";

/** The rule set read: what it answers, how long it takes, and whether it finished. */
const ruleSet = vi.hoisted(() => ({
  counted: null as string[] | null,
  delayMs: 0,
  settled: false,
}));
vi.mock("../src/turn-judgment-rules.js", async (original) => ({
  ...(await original<typeof import("../src/turn-judgment-rules.js")>()),
  countedOnlyRuleIds: async () => {
    await new Promise((done) => setTimeout(done, ruleSet.delayMs));
    ruleSet.settled = true;
    return ruleSet.counted;
  },
}));

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(async () => {
  const state = await mkdtemp(resolve(tmpdir(), "lervo-counted-reads-state-"));
  roots.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
  Object.assign(ruleSet, { counted: [LANGUAGE_RULE], delayMs: 0, settled: false });
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A repository whose record holds one turn that broke the language rule, held by no hold. */
async function repositoryWithLanguageBreak(): Promise<string> {
  const root = await storeCommandRepository(roots, "# A rule\n");
  const at = new Date(Date.now() - 10 * 60_000).toISOString();
  const entry: TurnJudgmentEntry = {
    turnKey: "turn-english",
    at,
    updatedAt: at,
    agentId: "agt_noel",
    sessionDigest: sha256("session"),
    turnDigest: sha256("turn-english"),
    provider: "claude",
    judge: null,
    status: "judged",
    rules: [{ ruleId: LANGUAGE_RULE, contentHash: sha256("rule"), result: "violated" }],
    violations: [
      {
        ruleId: LANGUAGE_RULE,
        kind: "message",
        index: 0,
        quote: "This is English.",
        judgmentDigest: sha256("judgment"),
        checkDigest: sha256("check"),
      },
    ],
    transcript: null,
  };
  await writeTurnJudgments(root, [entry], { now: new Date(), waitMs: 1000 });
  return root;
}

describe("the counted rules a report reads (ADR-0770)", () => {
  it("shows the rule set's counted rules in the violations command", async () => {
    const root = await repositoryWithLanguageBreak();
    const output = io(root);
    expect(await runKnowledgeRuleViolations(["--json"], output.value)).toBe(0);
    expect(JSON.parse(output.stdout.join(""))).toMatchObject({
      countedRules: [LANGUAGE_RULE],
      violations: [{ ruleId: LANGUAGE_RULE, counted: true, holdAwaited: false }],
      // The work ledger was read: a store with no work records hands none out (ADR-0883).
      sendBacks: { assignments: { unseen: 0 } },
    });
  });

  it("names a counted rule's breaks as counted on the attention line and in its step", async () => {
    const root = await repositoryWithLanguageBreak();
    const items = await readOwnerRuleTurnAttention(root, new Date());
    const violated = items.find((item) => item.kind === "owner_rule_violated");
    expect(violated).toMatchObject({ ruleId: LANGUAGE_RULE, counted: true, sentBack: 0 });
    expect(ownerRuleTurnStep(violated!).recommendation).toBe(
      `Keep owner rule ${LANGUAGE_RULE} in the turns ahead; its breaks are counted, never held`,
    );
  });

  it("lets the rule set read finish before the command refuses an unreadable record", async () => {
    const root = await storeCommandRepository(roots, "# A rule\n");
    const file = resolve(root, TURN_JUDGMENT_RECORD_PATH);
    await mkdir(resolve(file, ".."), { recursive: true });
    await writeFile(file, "{torn");
    ruleSet.delayMs = 50;
    const output = io(root);
    expect(await runKnowledgeRuleViolations([], output.value)).toBe(1);
    expect(output.stderr.join("")).toContain("exists but cannot be read (json)");
    expect(ruleSet.settled).toBe(true);
  });
});

describe("settledReads", () => {
  it("answers every value in order when each read succeeds", async () => {
    expect(await settledReads([Promise.resolve(1), Promise.resolve("two")])).toEqual([1, "two"]);
  });

  it("rejects with the first failure only after every read settled", async () => {
    const finished: string[] = [];
    const slow = new Promise<string>((done) =>
      setTimeout(() => {
        finished.push("slow");
        done("slow");
      }, 30),
    );
    await expect(
      settledReads([Promise.reject(new Error("first")), slow, Promise.reject(new Error("second"))]),
    ).rejects.toThrow("first");
    expect(finished).toEqual(["slow"]);
  });
});
