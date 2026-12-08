import { openProjectStorage } from "@lervo/project-storage";
import { ownerWrote, sha256, type WorkRecord } from "@lervo/repository-knowledge";
import {
  moveWork,
  readOwnerRulePointResults,
  readWorkLedger,
} from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { runAgentCommand } from "../src/agent-command.js";
import { runKnowledgeRuleEnforcement } from "../src/knowledge-rule-enforcement-command.js";
import { runWorkCommand } from "../src/work-command.js";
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
  return { root, juno, orin, claude, codex, run, deny, records, results };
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
    await at.deny("tool_call");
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
    expect(await at.results()).toEqual({ results: [], skipped: 0 });
  });

  it("refuses work other than a review to an any-provider agent, which may run on Codex", async () => {
    const at = await setup();
    await at.deny("work_record=deny codex_implementation");
    const count = (await at.records()).size;
    const refused = await at.run(at.juno, "assign", "--to", at.orin, ...work("Write the lexer"));
    expect(refused.code).toBe(1);
    expect(refused.error).toMatchObject({
      code: "work_rule_refused",
      ruleId: STORE_COMMAND_RULE_ID,
    });
    expect(refused.error?.message).toContain(
      "it gives work other than a review to an agent whose provider is any, which may run on Codex",
    );
    expect((await at.records()).size).toBe(count);
    expect((await at.results()) as { results: unknown[] }).toMatchObject({
      results: [{ point: "work_record", outcome: "refused", agentId: at.juno }],
    });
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
    expect((await at.results()) as { results: unknown[] }).toMatchObject({
      results: [{ point: "work_record", check: "deny codex_implementation" }],
    });
  });
});
