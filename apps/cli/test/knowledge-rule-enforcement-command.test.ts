import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { knowledgeRuleBlock, sha256 } from "@lervo/repository-knowledge";
import {
  ownerRuleDayReport,
  readDeliverableKnowledgeRules,
  turnJudgmentTriggers,
  writeOwnerKnowledgeRule,
  writeTurnJudgments,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  formatOwnerRuleDayReport,
  formatRuleEnforcement,
  runKnowledgeRuleEnforcement,
  runKnowledgeRuleReport,
} from "../src/knowledge-rule-enforcement-command.js";
import { runKnowledgeRules } from "../src/knowledge-store-command.js";
import { readOwnerRuleUnenforcedAttention } from "../src/owner-rule-enforcement-attention.js";
import type { TerminalConfirmation } from "../src/terminal-confirmation.js";
import { defaultTurnJudgmentRulePorts, turnJudgmentRules } from "../src/turn-judgment-rules.js";
import {
  migrateRulesToStore,
  STORE_COMMAND_RULE_ID as ruleId,
  storeCommandIo as io,
  storeCommandRepository,
} from "./knowledge-store-command-fixture.js";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
let stateDirectory = "";
beforeEach(async () => {
  stateDirectory = await mkdtemp(resolve(tmpdir(), "lervo-rule-enforcement-state-"));
  roots.push(stateDirectory);
  process.env.LERVO_USER_STATE_DIRECTORY = stateDirectory;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const text =
  "---\nlervo:\n  durableInstruction:\n    ruleId: x\n---\n\n# Keep the ADE's motion calm\n\nNo element moves without a reason.\n";
const noTerminal: TerminalConfirmation = async () => null;
const yes: TerminalConfirmation = async () => true;
const evidence = sha256("owner turn that decided where the rule is checked");

async function migrated(): Promise<string> {
  const root = await storeCommandRepository(roots, text);
  await migrateRulesToStore(root, new Map([[ruleId, text]]), stateDirectory);
  return root;
}

async function run(root: string, args: string[], confirm: TerminalConfirmation = noTerminal) {
  const output = io(root);
  const status = await runKnowledgeRuleEnforcement(args, output.value, confirm);
  return { status, stdout: output.stdout.join(""), stderr: output.stderr.join("") };
}

async function delivered(root: string) {
  const storage = await openKnowledgeStoreStorage(root, { home: stateDirectory });
  try {
    return (await readDeliverableKnowledgeRules(storage, root)).rules.find(
      (rule) => rule.ruleId === ruleId,
    );
  } finally {
    await storage.close();
  }
}

describe("lervo knowledge rules enforcement and report (ADR-0743)", () => {
  it("stores a rule's points as a store version and shows them in the list and the rule", async () => {
    const root = await migrated();
    // Before any profile, the rule is listed as undecided and shows to the owner.
    expect((await run(root, [])).stdout).toContain("[owner_rule_unenforced: no_profile]");
    expect(await readOwnerRuleUnenforcedAttention(root)).toMatchObject([
      { kind: "owner_rule_unenforced", rules: [{ ruleId, reason: "no_profile" }] },
    ]);

    // No terminal and no evidence: refused, and nothing is stored.
    const refused = await run(root, ["set", ruleId, "--point", "review"]);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("--evidence");
    expect((await delivered(root))?.enforcement ?? null).toBeNull();

    const asked = vi.fn(noTerminal);
    const set = await run(
      root,
      [
        "set",
        ruleId,
        "--point",
        "review",
        "--no-mechanism",
        "ci",
        "--evidence",
        evidence,
        "--json",
      ],
      asked,
    );
    expect(set.status, set.stderr).toBe(0);
    expect(asked).not.toHaveBeenCalled();
    expect(JSON.parse(set.stdout)).toMatchObject({
      ruleId,
      stored: true,
      version: expect.any(Number),
      enforcement: {
        points: [{ point: "review", check: "" }],
        noMechanism: ["ci"],
        none: null,
        by: "lervo",
        evidenceRefs: [evidence],
      },
    });
    expect((await delivered(root))?.enforcement).toMatchObject({ noMechanism: ["ci"] });

    // The same profile again stores no version.
    const again = await run(root, [
      "set",
      ruleId,
      "--point",
      "review",
      "--no-mechanism",
      "ci",
      "--evidence",
      evidence,
    ]);
    expect(again.stdout).toContain("nothing was stored");

    const list = await run(root, []);
    expect(list.stdout).toContain("[owner_rule_unenforced: review_only]");
    expect(list.stdout).toContain("  review\n  ci: no_mechanism\n");
    expect(await readOwnerRuleUnenforcedAttention(root)).toMatchObject([
      { rules: [{ ruleId, reason: "review_only", noMechanism: ["ci"] }] },
    ]);

    const show = io(root);
    expect(await runKnowledgeRules(["show", ruleId], show.value)).toBe(0);
    expect(show.stdout.join("")).toContain(
      "Enforced at: review · ci: no_mechanism (decided by Lervo",
    );

    // A ci point that names its check clears the rule from the owner's item.
    const owner = await run(
      root,
      ["set", ruleId, "--point", "review", "--point", "ci=pnpm ade:check"],
      yes,
    );
    expect(owner.status, owner.stderr).toBe(0);
    expect((await delivered(root))?.enforcement).toMatchObject({ by: "owner", noMechanism: [] });
    expect(await readOwnerRuleUnenforcedAttention(root)).toEqual([]);
  });

  it("shows a tool_call point of a rule with no narrower scope as no_mechanism, and never judges it there", async () => {
    // The fixture rule names no scope, as 7f11 does: delivery gives it to every action without
    // any call selecting it, so a tool_call point never brings it to the judge.
    const root = await migrated();
    const set = await run(
      root,
      ["set", ruleId, "--point", "tool_call=a command under ~/orca", "--point", "review"],
      yes,
    );
    expect(set.status, set.stderr).toBe(0);

    const list = await run(root, []);
    expect(list.stdout).toContain("[owner_rule_unenforced: review_only]");
    expect(list.stdout).toContain("  review\n  tool_call: no_mechanism\n");
    expect(await readOwnerRuleUnenforcedAttention(root)).toMatchObject([
      { rules: [{ ruleId, reason: "review_only", noMechanism: ["tool_call"] }] },
    ]);
    const show = io(root);
    expect(await runKnowledgeRules(["show", ruleId], show.value)).toBe(0);
    expect(show.stdout.join("")).toContain(
      "Enforced at: review · tool_call: no_mechanism (decided by the owner",
    );
    expect(show.stdout.join("")).toContain(
      "its tool_call point reaches only a rule with a narrower scope",
    );

    // A turn that pushes under ~/orca still does not send the rule to the judge.
    const rule = (await delivered(root))!;
    const triggers = turnJudgmentTriggers({
      reading: claudeKnowledge,
      transcript: {
        lines: [
          JSON.stringify({
            type: "assistant",
            message: {
              id: "m",
              model: "m",
              content: [
                { type: "tool_use", name: "Bash", input: { command: "git -C ~/orca/lervo push" } },
              ],
            },
          }),
        ],
        end: 0,
        earlierNotRead: false,
      },
      executionRoot: root,
    });
    expect(triggers).toContainEqual({ kind: "action", action: "push" });
    const chosen = await turnJudgmentRules(
      {
        evidenceRoot: root,
        executionRoot: root,
        provider: "claude",
        providerSessionId: "s",
        now: new Date(),
        triggers,
      },
      {
        ...defaultTurnJudgmentRulePorts,
        repositoryWide: async () => [
          { ruleId, contentHash: rule.contentHash, text: knowledgeRuleBlock(rule) },
        ],
        writesSelected: async () => [],
      },
    );
    expect(chosen?.byId.has(ruleId)).toBe(true);
    expect(chosen?.selected).toEqual([]);

    // A rule with tool_call and turn_words is read for its words every turn instead.
    expect(
      (await run(root, ["set", ruleId, "--point", "tool_call", "--point", "turn_words"], yes))
        .status,
    ).toBe(0);
    const words = await turnJudgmentRules(
      {
        evidenceRoot: root,
        executionRoot: root,
        provider: "claude",
        providerSessionId: "s",
        now: new Date(),
      },
      {
        ...defaultTurnJudgmentRulePorts,
        repositoryWide: async () => [
          { ruleId, contentHash: rule.contentHash, text: knowledgeRuleBlock(rule) },
        ],
        writesSelected: async () => [],
      },
    );
    expect(words?.selected.map((selected) => selected.ruleId)).toEqual([ruleId]);
  });

  it("refuses a profile that is not one, and stores nothing", async () => {
    const root = await migrated();
    for (const args of [
      ["set", ruleId, "--point", "ci", "--evidence", evidence],
      ["set", ruleId, "--point", "review", "--none", "policy", "--evidence", evidence],
      ["set", ruleId, "--evidence", evidence],
      ["set", ruleId, "--point", "audit", "--evidence", evidence],
      ["set", ruleId, "--none", "later", "--evidence", evidence],
    ]) {
      const result = await run(root, args);
      expect(result.status, args.join(" ")).toBe(1);
    }
    // A person at a terminal who does not answer yes records nothing either.
    const declined = await run(root, ["set", ruleId, "--point", "review"], async () => false);
    expect(declined.status).toBe(1);
    expect(declined.stderr).toContain("It was not confirmed. Nothing was changed.");
    expect((await delivered(root))?.enforcement ?? null).toBeNull();
  });

  it("lists the rules in force, dormant ones included, and never a superseded or retired one", () => {
    const listed = formatRuleEnforcement({
      rules: [
        { ruleId: "rule_a", title: "In force", state: "active" },
        { ruleId: "rule_b", title: "Dormant", state: "dormant" },
        { ruleId: "rule_c", title: "Superseded", state: "superseded" },
        { ruleId: "rule_d", title: "Retired", state: "retired" },
      ],
      unreadable: [],
    });
    expect(listed).toContain("rule_a  In force");
    expect(listed).toContain("rule_b  Dormant");
    expect(listed).not.toContain("rule_c");
    expect(listed).not.toContain("rule_d");
  });

  it("drops the profile when the owner rewrites the rule, so the new text is decided again", async () => {
    const root = await migrated();
    expect((await run(root, ["set", ruleId, "--none", "policy"], yes)).status).toBe(0);
    expect((await delivered(root))?.enforcement).toMatchObject({ none: "policy" });
    const storage = await openKnowledgeStoreStorage(root, { home: stateDirectory });
    try {
      const written = await writeOwnerKnowledgeRule(storage, {
        statementId: "kinstruction_rewrite",
        ruleId,
        text: text.replace("without a reason", "without a stated reason"),
        supersedes: [],
      });
      expect(written.outcome).toBe("publish");
    } finally {
      await storage.close();
    }
    expect((await delivered(root))?.enforcement ?? null).toBeNull();
    expect((await run(root, [])).stdout).toContain("[owner_rule_unenforced: no_profile]");
  });

  it("reports a day per rule with the turn judge's counts and the points no record holds", async () => {
    const root = await migrated();
    expect(
      (
        await run(
          root,
          [
            "set",
            ruleId,
            "--point",
            "turn_words=the turn judge at Stop",
            "--point",
            "ci=pnpm ade:check",
          ],
          yes,
        )
      ).status,
    ).toBe(0);
    const day = new Date().toISOString().slice(0, 10);
    const at = `${day}T00:00:01.000Z`;
    await writeTurnJudgments(
      root,
      [
        {
          turnKey: "t1",
          at,
          updatedAt: at,
          agentId: "agt_noel",
          sessionDigest: "sha256:session",
          turnDigest: "sha256:t1",
          provider: "claude",
          judge: null,
          status: "judged",
          rules: [{ ruleId, contentHash: sha256(text), result: "violated" }],
          violations: [],
          transcript: null,
        },
      ],
      { now: new Date(), waitMs: 1000 },
    );
    const output = io(root);
    expect(await runKnowledgeRuleReport(["--day", day], output.value)).toBe(0);
    const report = output.stdout.join("");
    expect(report).toContain(`Owner rules on ${day} (UTC)`);
    expect(report).toContain(
      "  turn_words: the turn judge at Stop: given 1 · kept 0 · violated 1 · cleared 0",
    );
    expect(report).toContain("  ci: pnpm ade:check: not recorded by Lervo");
    expect(report).toContain("Escalation steps (ADR-0744): not recorded by this CLI yet.");

    const json = io(root);
    expect(await runKnowledgeRuleReport(["--day", day, "--json"], json.value)).toBe(0);
    expect(JSON.parse(json.stdout.join(""))).toMatchObject({
      day,
      escalation: null,
      rules: [{ ruleId, turnJudge: { given: 1, violated: 1 } }],
    });

    // A day the judgment record no longer keeps, with no report written for it, says so.
    const old = io(root);
    expect(await runKnowledgeRuleReport(["--day", "2020-01-01"], old.value)).toBe(1);
    expect(old.stderr.join("")).toContain("no report is kept for 2020-01-01");
  });

  it("prints the turn judge's counts on their own line only for a row no counted point shows", () => {
    const at = "2026-12-06T10:00:00.000Z";
    const judged = (ruleId: string) => ({
      turnKey: `t-${ruleId}`,
      at,
      updatedAt: at,
      agentId: "agt_noel",
      sessionDigest: "sha256:session",
      turnDigest: `sha256:${ruleId}`,
      provider: "claude" as const,
      judge: null,
      status: "judged" as const,
      rules: [{ ruleId, contentHash: "sha256:a", result: "kept" as const }],
      violations: [],
      transcript: null,
    });
    const profile = (point: "turn_words" | "review") => ({
      basedOn: `sha256:${"a".repeat(64)}`,
      points: [{ point, check: "" }],
      none: null,
      noMechanism: [],
      by: "owner" as const,
      evidenceRefs: [],
      decidedAt: at,
    });
    const report = formatOwnerRuleDayReport(
      ownerRuleDayReport({
        day: "2026-12-06",
        entries: ["rule_words", "rule_review", "rule_new", "rule_gone"].map(judged),
        rules: [
          {
            ruleId: "rule_words",
            title: "Words",
            state: "active",
            enforcement: profile("turn_words"),
          },
          {
            ruleId: "rule_review",
            title: "Review",
            state: "active",
            enforcement: profile("review"),
          },
          { ruleId: "rule_new", title: "New", state: "active" },
        ],
        unreadable: [],
        now: new Date("2026-12-07T01:00:00.000Z"),
      }),
    );
    const block = (ruleId: string) => {
      const lines = report.split("\n");
      const start = lines.findIndex((line) => line.startsWith(`${ruleId}  `));
      const end = lines.findIndex((line, at) => at > start && !line.startsWith("  "));
      return lines.slice(start + 1, end);
    };
    const counts = "given 1 · kept 1 · violated 0 · cleared 0 · not judgeable 0 · unchecked 0";
    expect(block("rule_words")).toEqual([`  turn_words: ${counts}`]);
    expect(block("rule_review")).toEqual([
      "  review: review verdicts are not recorded by Lervo yet",
      `  turn judge: ${counts}`,
    ]);
    expect(block("rule_new")).toEqual([
      "  no enforcement profile for its current text",
      `  turn judge: ${counts}`,
    ]);
    expect(block("rule_gone")).toEqual([`  turn judge: ${counts}`]);
  });
});
