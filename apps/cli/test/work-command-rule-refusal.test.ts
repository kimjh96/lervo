import { execFileSync } from "node:child_process";

import { openProjectStorage } from "@lervo/project-storage";
import { ownerWrote, sha256, type WorkRecord } from "@lervo/repository-knowledge";
import {
  moveWork,
  readOwnerRulePointResults,
  readWorkLedger,
} from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { runAgentCommand } from "../src/agent-command.js";
import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import { runKnowledgeRuleEnforcement } from "../src/knowledge-rule-enforcement-command.js";
import { runWorkCommand } from "../src/work-command.js";
import { readReviewRules, reviewRuleWords } from "../src/work-review-rule-words.js";
import { defaultWorkMoveRefusalPorts } from "../src/work-rule-move-refusal.js";
import {
  caller,
  CONVERSATION,
  io,
  repository,
  sessionOf,
  useSessionFixture,
} from "./agent-session-fixture.js";
import { migrateRulesToStore, STORE_COMMAND_RULE_ID } from "./knowledge-store-command-fixture.js";

useSessionFixture();

const RULE_TEXT =
  "# Codex only reviews\n\nImplementation is done by Claude; Codex is used only for review.\n";
const ROOT = `pli_${"1".repeat(24)}`;
const CODEX_ROOM = `wsp_${"c".repeat(24)}`;

/** Records the lead launch of a conversation of the fixture's project that runs on Codex. */
async function codexConversation(agentId: string): Promise<void> {
  await recordHostedLaunch(hostedLaunchRecordsPath(), {
    schemaVersion: 1,
    workspaceId: CODEX_ROOM,
    sessionId: "codex-room-session",
    provider: "codex",
    projectId: "prj_sessionfixture1",
    branch: "lervo/codex-room",
    conversationMode: "native",
    argumentDigest: `sha256:${"0".repeat(64)}`,
    settingsDigest: null,
    mcpConfigDigest: null,
    preparedAt: new Date().toISOString(),
    agentId,
  });
}

interface Answer {
  code: number;
  record?: WorkRecord;
  error?: { code: string; message: string; ruleId?: string };
  text: string;
}

/**
 * A repository whose one owner rule is in the store, with Juno and Orin, hired with the default
 * provider `any`, and a Claude and a Codex agent.
 */
async function setup() {
  const { root, juno, orin } = await repository(22);
  const hire = async (provider: string) => {
    const hired = io(root);
    expect(
      await runAgentCommand(
        ["hire", "--role", "developer", "--provider", provider, "--write", "--json"],
        hired.value,
      ),
      hired.stderr.join(""),
    ).toBe(0);
    return (JSON.parse(hired.stdout.join("")) as { agentId: string }).agentId;
  };
  const codex = await hire("codex");
  const claude = await hire("claude");
  await migrateRulesToStore(
    root,
    new Map([[STORE_COMMAND_RULE_ID, RULE_TEXT]]),
    process.env.LERVO_USER_STATE_DIRECTORY!,
  );
  const run = async (agentId: string, ...args: string[]): Promise<Answer> => {
    const session = io(root);
    const code = await runWorkCommand([...args, "--json"], session.value, caller(agentId));
    const output = session.stdout.join("");
    return {
      code,
      text: output + session.stderr.join(""),
      ...(output === "" ? {} : (JSON.parse(output) as object)),
    };
  };
  const deny = async (point: string) => {
    const set = io(root);
    const args = ["set", STORE_COMMAND_RULE_ID, "--point", point];
    expect(
      await runKnowledgeRuleEnforcement(
        [...args, "--evidence", sha256("owner turn")],
        set.value,
        async () => null,
      ),
      set.stderr.join(""),
    ).toBe(0);
  };
  const storage = await openProjectStorage(root);
  try {
    moveWork(
      storage,
      (ledger) =>
        ownerWrote(ledger, {
          agent: { kind: "agent", agentId: juno, workspaceId: CONVERSATION },
          itemId: ROOT,
          title: "The owner's message",
          startsTurn: true,
          now: new Date().toISOString(),
        }),
      {
        now: new Date().toISOString(),
        providerSessionDigest: sha256(`claude\0${sessionOf(juno)}`),
      },
    );
  } finally {
    await storage.close();
  }
  const records = async () => {
    const opened = await openProjectStorage(root);
    try {
      return readWorkLedger(opened).records;
    } finally {
      await opened.close();
    }
  };
  const results = async () =>
    readOwnerRulePointResults(root, new Date().toISOString().slice(0, 10));
  /** Each recorded result as its outcome, point, and the agent whose move it was. */
  const outcomes = async () => {
    const read = await results();
    if (read === "unreadable") throw new Error("The point results did not read.");
    return read.results.map((entry) => [entry.outcome, entry.point, entry.agentId]);
  };
  return { root, juno, orin, claude, codex, run, deny, records, results, outcomes };
}

const work = (title: string, ...extra: string[]) => [
  "--title",
  title,
  "--done-when",
  "Its tests pass",
  "--parent",
  ROOT,
  ...extra,
];

describe("lervo work refuses a move an owner rule denies (ADR-0743, work_record)", () => {
  it("gives Codex work while no rule names the denial, then refuses it once one does", async () => {
    const at = await setup();
    // A rule with no move denial refuses nothing, and nothing is recorded.
    await at.deny("tool_call=a call that gives Codex work");
    const before = await at.run(at.juno, "assign", "--to", at.codex, ...work("Write the parser"));
    expect(before.code, before.text).toBe(0);

    await at.deny("work_record=deny codex_implementation");
    const count = (await at.records()).size;
    const refused = await at.run(at.juno, "assign", "--to", at.codex, ...work("Write the lexer"));
    expect(refused.code).toBe(1);
    expect(refused.error).toMatchObject({
      code: "work_rule_refused",
      ruleId: STORE_COMMAND_RULE_ID,
    });
    expect(refused.error?.message).toBe(
      `Refused by owner rule ${STORE_COMMAND_RULE_ID} (Codex only reviews): it gives work other than a review to an agent whose provider is codex. No work was given (deny codex_implementation). Lervo recorded the refusal as this rule's work_record result.`,
    );
    // No record was written, and the refusal is the rule's work_record result.
    expect((await at.records()).size).toBe(count);
    const recorded = await at.results();
    expect(recorded).toMatchObject({
      results: [
        {
          ruleId: STORE_COMMAND_RULE_ID,
          point: "work_record",
          outcome: "refused",
          check: "deny codex_implementation",
          provider: "claude",
          sessionDigest: sha256(sessionOf(at.juno)),
          agentId: at.juno,
        },
      ],
      skipped: 0,
    });
  });

  it("allows a review given to Codex or an any-provider agent, and work given to Claude", async () => {
    const at = await setup();
    await at.deny("work_record=deny codex_implementation");
    const parser = await at.run(at.juno, "assign", "--to", at.claude, ...work("Write the parser"));
    expect(parser.code, parser.text).toBe(0);
    for (const reviewer of [at.codex, at.orin]) {
      const review = await at.run(
        at.juno,
        "assign",
        "--to",
        reviewer,
        ...work("Review the parser", "--reviews", parser.record!.itemId),
      );
      expect(review.code, review.text).toBe(0);
    }
    // The work the denial checked and let pass keeps the rule; a review is never checked.
    expect(await at.outcomes()).toEqual([["kept", "work_record", at.juno]]);
  });

  it("gives work other than a review to an any-provider agent in a conversation on Claude", async () => {
    const at = await setup();
    await at.deny("work_record=deny codex_implementation");
    // The conversation's lead runs on Claude, so the agent that joins it to do the work does too.
    const lexer = await at.run(at.juno, "assign", "--to", at.orin, ...work("Write the lexer"));
    expect(lexer.code, lexer.text).toBe(0);
    expect(await at.outcomes()).toEqual([["kept", "work_record", at.juno]]);
  });

  it("refuses work other than a review in a conversation on Codex, even to Claude, and allows a review", async () => {
    const at = await setup();
    await codexConversation(at.codex);
    await at.deny("work_record=deny codex_implementation");
    const count = (await at.records()).size;
    const there = ["--in", CODEX_ROOM];
    const refused = await at.run(
      at.juno,
      "assign",
      "--to",
      at.claude,
      ...work("Write the lexer", ...there),
    );
    expect(refused.code).toBe(1);
    expect(refused.error).toMatchObject({
      code: "work_rule_refused",
      ruleId: STORE_COMMAND_RULE_ID,
    });
    expect(refused.error?.message).toContain(
      "it gives work other than a review in a conversation that runs on codex",
    );
    expect((await at.records()).size).toBe(count);

    // Handing existing work into that conversation is refused the same way.
    const parser = await at.run(at.juno, "assign", "--to", at.claude, ...work("Write the parser"));
    expect(parser.code, parser.text).toBe(0);
    const handed = await at.run(
      at.juno,
      "assign",
      parser.record!.itemId,
      "--to",
      at.orin,
      ...there,
    );
    expect(handed.code).toBe(1);
    expect(handed.error?.message).toContain(
      "it hands work other than a review in a conversation that runs on codex",
    );
    expect((await at.records()).get(parser.record!.itemId)?.worker).toMatchObject({
      agentId: at.claude,
    });

    // A review given there passes.
    const review = await at.run(
      at.juno,
      "assign",
      "--to",
      at.codex,
      ...work("Review the parser", "--reviews", parser.record!.itemId, ...there),
    );
    expect(review.code, review.text).toBe(0);
    expect(await at.outcomes()).toEqual([
      ["refused", "work_record", at.juno],
      ["kept", "work_record", at.juno],
      ["refused", "work_record", at.juno],
    ]);
  });

  it("records the rules a review verdict names as kept or violated, once the verdict is written", async () => {
    const at = await setup();
    await at.deny("review=the reviewer reads the diff");
    const parser = await at.run(at.juno, "assign", "--to", at.claude, ...work("Write the parser"));
    expect(parser.code, parser.text).toBe(0);
    const review = await at.run(
      at.juno,
      "assign",
      "--to",
      at.orin,
      ...work("Review the parser", "--reviews", parser.record!.itemId),
    );
    expect(review.code, review.text).toBe(0);
    const reviewId = review.record!.itemId;
    const verdict = (...args: string[]) => at.run(at.orin, "done", reviewId, ...args);

    // A rule with no review point, or an approval that names a violation, gives no verdict.
    const unknown = await verdict("--approve", "--rule-kept", `rule_${"9".repeat(24)}`);
    expect(unknown.error).toMatchObject({ code: "work_rule_not_reviewed" });
    const approved = await verdict("--approve", "--rule-violated", STORE_COMMAND_RULE_ID);
    expect(approved.error).toMatchObject({ code: "work_usage" });
    expect((await at.records()).get(reviewId)?.state).toBe(review.record!.state);
    expect(await at.outcomes()).toEqual([]);

    const problem = await verdict(
      "--problem",
      "The parser drops the last token; keep it.",
      "--rule-violated",
      STORE_COMMAND_RULE_ID,
    );
    expect(problem.code, problem.text).toBe(0);
    const read = await at.results();
    expect(read).toMatchObject({
      results: [
        {
          ruleId: STORE_COMMAND_RULE_ID,
          point: "review",
          outcome: "violated",
          check: "the reviewer reads the diff",
          provider: "claude",
          sessionDigest: sha256(sessionOf(at.orin)),
          agentId: at.orin,
          subject: `work:${reviewId}@none`,
        },
      ],
      skipped: 0,
    });
  });

  it("gives no approval of a commit until it judges the rule its change reaches (ADR-0890)", async () => {
    const at = await setup();
    await at.deny("review=the reviewer reads the diff");
    const parser = await at.run(at.juno, "assign", "--to", at.claude, ...work("Write the parser"));
    const review = await at.run(
      at.juno,
      "assign",
      "--to",
      at.orin,
      ...work("Review the parser", "--reviews", parser.record!.itemId),
    );
    expect(review.code, review.text).toBe(0);
    const reviewId = review.record!.itemId;
    const head = execFileSync("git", ["-C", at.root, "rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim();
    const approve = (...args: string[]) =>
      at.run(at.orin, "done", reviewId, "--approve", "--commit", head, ...args);

    const bare = await approve();
    expect(bare.code).toBe(1);
    expect(bare.error).toMatchObject({
      code: "work_rules_unjudged",
      ruleIds: [STORE_COMMAND_RULE_ID],
    });
    const nowhere = await approve("--rule-kept", `${STORE_COMMAND_RULE_ID}=no/such.ts:1`);
    expect(nowhere.error).toMatchObject({ code: "work_rule_evidence_invalid" });
    expect((await at.records()).get(reviewId)?.verdicts).toEqual([]);
    expect(await at.outcomes()).toEqual([]);

    const judged = await approve("--rule-untouched", STORE_COMMAND_RULE_ID);
    expect(judged.code, judged.text).toBe(0);
    expect(await at.outcomes()).toEqual([["untouched", "review", at.orin]]);
    const given = (await at.records()).get(reviewId)!.verdicts.at(-1)!;
    expect(reviewRuleWords(await readReviewRules(at.root, reviewId, given))).toBe(
      "owner rules judged: 0 kept, 0 violated, 1 not touched, 0 not known",
    );
  });

  it("reads a conversation's provider from its lead launch, and none for one never launched", async () => {
    const at = await setup();
    await codexConversation(at.codex);
    const read = defaultWorkMoveRefusalPorts.conversationProvider;
    expect(await read(CODEX_ROOM)).toBe("codex");
    expect(await read(CONVERSATION)).toBe("claude");
    expect(await read(`wsp_${"e".repeat(24)}`)).toBeNull();
  });

  it("refuses handing work other than a review to Codex, and allows handing a review", async () => {
    const at = await setup();
    await at.deny("work_record=deny codex_implementation");
    const parser = await at.run(at.juno, "assign", "--to", at.claude, ...work("Write the parser"));
    expect(parser.code, parser.text).toBe(0);
    // The review is Juno's own, then handed to Codex below.
    const review = await at.run(
      at.juno,
      "assign",
      "--to",
      at.juno,
      ...work("Review the parser", "--reviews", parser.record!.itemId),
    );
    expect(review.code, review.text).toBe(0);

    const handed = await at.run(at.juno, "assign", parser.record!.itemId, "--to", at.codex);
    expect(handed.code).toBe(1);
    expect(handed.error?.message).toContain(
      "it hands work other than a review to an agent whose provider is codex",
    );
    expect((await at.records()).get(parser.record!.itemId)?.worker).toMatchObject({
      agentId: at.claude,
    });

    const reviewHanded = await at.run(at.juno, "assign", review.record!.itemId, "--to", at.codex);
    expect(reviewHanded.code, reviewHanded.text).toBe(0);
    expect((await at.records()).get(review.record!.itemId)?.worker).toMatchObject({
      agentId: at.codex,
    });
    expect(await at.outcomes()).toEqual([
      ["kept", "work_record", at.juno],
      ["refused", "work_record", at.juno],
    ]);
  });
});
