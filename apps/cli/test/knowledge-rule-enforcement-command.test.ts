import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { knowledgeRuleBlock, sha256, type KnowledgeRuleScope } from "@lervo/repository-knowledge";
import {
  changeKnowledgeRule,
  ownerRuleDayReport,
  readDeliverableKnowledgeRules,
  TURN_JUDGMENT_RECORD_PATH,
  turnJudgmentScope,
  updateSendBackRecord,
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
import { runKnowledgeRuleViolations } from "../src/knowledge-rule-violations-command.js";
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

const NO_SCOPE: KnowledgeRuleScope = { paths: [], roles: [], phases: [], actions: [] };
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

  it("judges a tool_call rule with no narrower scope in every turn that made a call", async () => {
    // The fixture rule names no scope, as 7f11 does: delivery gives it to every action, so a turn
    // that runs any call delivered it, and its tool_call point is a machine point the owner's
    // item does not list.
    const root = await migrated();
    const set = await run(
      root,
      ["set", ruleId, "--point", "tool_call=a command under ~/orca", "--point", "review"],
      yes,
    );
    expect(set.status, set.stderr).toBe(0);
    expect((await run(root, [])).stdout).not.toContain("owner_rule_unenforced");
    expect(await readOwnerRuleUnenforcedAttention(root)).toEqual([]);
    const show = io(root);
    expect(await runKnowledgeRules(["show", ruleId], show.value)).toBe(0);
    expect(show.stdout.join("")).toContain("tool_call: a command under ~/orca");
    expect(show.stdout.join("")).not.toContain("no_mechanism");

    const rule = (await delivered(root))!;
    const ports = {
      ...defaultTurnJudgmentRulePorts,
      repositoryWide: async () => [
        { ruleId, contentHash: rule.contentHash, text: knowledgeRuleBlock(rule) },
      ],
      writesSelected: async () => [],
    };
    const selection = {
      evidenceRoot: root,
      executionRoot: root,
      provider: "claude" as const,
      providerSessionId: "s",
      now: new Date(),
    };
    // A turn that pushes under ~/orca sends the rule to the judge.
    const scope = turnJudgmentScope({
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
      },
      executionRoot: root,
    });
    expect(scope.everyRule).toBe(true);
    const pushed = await turnJudgmentRules({ ...selection, ...scope }, ports);
    expect(pushed?.selected.map((selected) => selected.ruleId)).toEqual([ruleId]);
    // A turn that made no call and no write delivered it nowhere, so it is not judged there.
    const quiet = await turnJudgmentRules(selection, ports);
    expect(quiet?.byId.has(ruleId)).toBe(true);
    expect(quiet?.selected).toEqual([]);
  });

  it("reads every narrower rule from the store after a command, path rules included (ADR-0808)", async () => {
    const scoped =
      "---\nlervo:\n  durableInstruction:\n    ruleId: x\n    scope:\n      paths: [apps/ade/**]\n---\n\n# Keep the ADE's motion calm\n\nNo element moves without a reason.\n";
    const root = await storeCommandRepository(roots, scoped);
    await migrateRulesToStore(root, new Map([[ruleId, scoped]]), stateDirectory);
    const read = (everyRule: boolean) =>
      defaultTurnJudgmentRulePorts.named({
        evidenceRoot: root,
        executionRoot: root,
        ruleIds: [],
        triggers: [],
        everyRule,
      });
    // A command's writes are not read, so the ADE rule is judged although no path named apps/ade.
    expect((await read(true))?.scoped.map((rule) => rule.ruleId)).toEqual([ruleId]);
    expect((await read(false))?.scoped).toEqual([]);
  });

  it("names no rule the owner ended, so a turn is judged against it nowhere (ADR-0955)", async () => {
    const root = await migrated();
    const named = () =>
      defaultTurnJudgmentRulePorts.named({
        evidenceRoot: root,
        executionRoot: root,
        ruleIds: [ruleId],
        triggers: [],
        everyRule: true,
      });
    expect((await named())?.named.map((rule) => rule.ruleId)).toEqual([ruleId]);
    const storage = await openKnowledgeStoreStorage(root, { home: stateDirectory });
    try {
      await changeKnowledgeRule(storage, {
        ruleId,
        now: new Date("2026-12-06T15:00:00.000Z"),
        request: {
          kind: "state",
          toState: "retired",
          reason: "owner_said",
          by: "owner",
          evidenceRefs: [],
        },
      });
    } finally {
      await storage.close();
    }
    const after = await named();
    expect(after?.named).toEqual([]);
    expect(after?.scoped).toEqual([]);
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
        { ruleId: "rule_a", title: "In force", state: "active", scope: NO_SCOPE },
        { ruleId: "rule_b", title: "Dormant", state: "dormant", scope: NO_SCOPE },
        { ruleId: "rule_c", title: "Superseded", state: "superseded", scope: NO_SCOPE },
        { ruleId: "rule_d", title: "Retired", state: "retired", scope: NO_SCOPE },
      ],
      unreadable: [],
    });
    expect(listed).toContain("rule_a  In force");
    expect(listed).toContain("rule_b  Dormant");
    expect(listed).not.toContain("rule_c");
    expect(listed).not.toContain("rule_d");
  });

  it("names the scope actions no point acts on, beside the rule's scope_uncovered (ADR-0852)", () => {
    const listed = formatRuleEnforcement({
      rules: [
        {
          ruleId: "rule_edit",
          title: "Fix where the invariant lives",
          state: "active",
          scope: { ...NO_SCOPE, actions: ["assign", "edit", "push"] },
          enforcement: {
            basedOn: sha256("rule_edit"),
            points: [{ point: "turn_words", check: "the turn that reports a fix" }],
            none: null,
            noMechanism: [],
            by: "lervo",
            evidenceRefs: [evidence],
            decidedAt: "2026-12-18T00:00:00.000Z",
          },
        },
      ],
      unreadable: [],
    });
    expect(listed).toContain(
      "rule_edit  Fix where the invariant lives  [owner_rule_unenforced: scope_uncovered]",
    );
    expect(listed).toContain("  no point acts on its scope's edit, push\n");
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
    // ADR-0945: the same day's break that went back at a tool call.
    await updateSendBackRecord(
      root,
      { provider: "claude", providerSessionId: "session" },
      () => ({
        record: {
          provider: "claude",
          transcriptPath: null,
          checkedTo: 0,
          unchecked: { stretches: 0, bytes: 0 },
          updatedAt: at,
          sendBacks: [
            {
              id: "rsb_1",
              source: "line_check",
              ruleId,
              rule: "A rule.",
              quote: "Words.",
              path: null,
              range: null,
              foundAt: at,
              deliveredAt: at,
              deliveredOffset: 1,
              outcome: "kept",
            },
          ],
        },
        result: null,
      }),
      { waitMs: 1000 },
    );
    const output = io(root);
    expect(await runKnowledgeRuleReport(["--day", day], output.value)).toBe(0);
    const report = output.stdout.join("");
    expect(report).toContain(`Owner rules on ${day} (UTC)`);
    expect(report).toContain(
      "  turn_words: the turn judge at Stop: given 1 · kept 0 · violated 1 · cleared 0",
    );
    expect(report).toContain(
      "  ci: pnpm ade:check: names no workflow job, so Lervo reads no result for it",
    );
    expect(report).toContain(
      "Escalation steps (ADR-0744): no agent broke one rule in a second turn within a day.",
    );
    expect(report).toContain(
      "Consequential actions (ADR-0855): none checked on the day (no record after event 0).",
    );

    expect(report).toContain("at the next tool call: 1 break · put right 1 · broken again 0");

    const json = io(root);
    expect(await runKnowledgeRuleReport(["--day", day, "--json"], json.value)).toBe(0);
    expect(JSON.parse(json.stdout.join(""))).toMatchObject({
      day,
      escalation: [],
      rules: [{ ruleId, turnJudge: { given: 1, violated: 1 } }],
      judgmentErrorSample: { reread: 65, wrong: 42, undecided: 1 },
    });

    // A day the judgment record no longer keeps, with no report written for it, says so.
    const old = io(root);
    expect(await runKnowledgeRuleReport(["--day", "2020-01-01"], old.value)).toBe(1);
    expect(old.stderr.join("")).toContain("no report is kept for 2020-01-01");
  });

  it("refuses with the reason when the turn judgment record cannot be read (ADR-0757)", async () => {
    const root = await migrated();
    const file = resolve(root, TURN_JUDGMENT_RECORD_PATH);
    await mkdir(resolve(file, ".."), { recursive: true });
    await writeFile(file, "{torn");
    const day = new Date().toISOString().slice(0, 10);
    const report = io(root);
    expect(await runKnowledgeRuleReport(["--day", day], report.value)).toBe(1);
    expect(report.stderr.join("")).toContain("exists but cannot be read (json)");
    expect(report.stdout.join("")).toBe("");
    const violations = io(root);
    expect(await runKnowledgeRuleViolations([], violations.value)).toBe(1);
    expect(violations.stderr.join("")).toContain("exists but cannot be read (json)");
    expect(violations.stdout.join("")).toBe("");
    expect(await readFile(file, "utf8")).toBe("{torn");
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
            scope: NO_SCOPE,
            enforcement: profile("turn_words"),
          },
          {
            ruleId: "rule_review",
            title: "Review",
            state: "active",
            scope: NO_SCOPE,
            enforcement: profile("review"),
          },
          {
            ruleId: "rule_reviews",
            title: "Reviews",
            state: "active",
            scope: NO_SCOPE,
            enforcement: {
              ...profile("review"),
              points: [{ point: "tool_call", check: "deny path ~/orca" }],
            },
          },
          { ruleId: "rule_new", title: "New", state: "active", scope: NO_SCOPE },
        ],
        unreadable: [],
        pointResults: {
          results: [
            {
              at,
              ruleId: "rule_reviews",
              point: "tool_call",
              outcome: "refused",
              check: "deny path ~/orca",
              provider: "claude",
              sessionDigest: "sha256:s",
              agentId: "agt_noel",
            },
            {
              at,
              ruleId: "rule_review",
              point: "review",
              outcome: "violated",
              check: "",
              provider: "claude",
              sessionDigest: "sha256:s",
              agentId: "agt_orin",
              subject: "work:pli_1@none",
            },
          ],
          skipped: 2,
        },
        ci: { status: "unreadable", reason: "GitHub could not be read through gh" },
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
      "  review: kept 0 · violated 1 · counts the verdicts that name the rule",
      `  turn judge: ${counts}`,
    ]);
    expect(block("rule_new")).toEqual([
      "  no enforcement profile for its current text",
      `  turn judge: ${counts}`,
    ]);
    expect(block("rule_gone")).toEqual([`  turn judge: ${counts}`]);
    expect(block("rule_reviews")).toEqual([
      "  tool_call: deny path ~/orca: refused 1 · allowed calls are not counted",
    ]);
    expect(report).toContain(
      "The day's point result record had 2 lines that did not read, not counted.",
    );
    expect(report).toContain(
      "CI jobs could not be read when the report was written: GitHub could not be read through gh.",
    );
  });
});
