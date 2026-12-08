// ADR-0770: one contract for every hold a `Stop` gives. A hold comes after the turn's last message
// is shown, so it asks only for actions the turn left undone and never for that message again;
// `joinStopBlocks` says once, at the end of every block, that the message is shown.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { TURN_PROMISE_REQUIREMENT_ID } from "@lervo/repository-knowledge";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { HELD_MESSAGE_SHOWN, joinStopBlocks } from "../src/terminal-stop-decision.js";
import { turnJudgmentHoldText } from "../src/turn-judgment-hold-text.js";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const cliSource = resolve(repository, "apps/cli/src");

/**
 * Every source whose strings a `Stop` hold carries: each `*-stop.ts` module, and the modules the
 * blocks `stopBlockReason` and the first `Stop` join take their text from.
 */
const HOLD_SOURCES = [
  ...readdirSync(cliSource)
    .filter((name) => name.endsWith("-stop.ts"))
    .map((name) => `apps/cli/src/${name}`),
  "apps/cli/src/terminal-stop-decision.ts",
  "apps/cli/src/turn-judgment-hold-text.ts",
  "apps/cli/src/reconciliation-message.ts",
  "apps/cli/src/conversation-turn-reconciliation.ts",
  "apps/cli/src/terminal-freshness-turn-end.ts",
  "packages/repository-knowledge/src/document-freshness-turn-end.ts",
];

/**
 * A clause that asks for words again: write, send, or say, then again or over; or repeat,
 * restate, rewrite, or resend. A clause that says not or never is the opposite, as in
 * `HELD_MESSAGE_SHOWN`.
 */
const ASKS_AGAIN =
  /\b(?:writ(?:e|es|ing|ten)|send(?:s|ing)?|say(?:s|ing)?)\b[^.;:!?]*\b(?:again|over)\b|\b(?:repeat|restat|rewrit|resend|re-send|re-writ)\w*/iu;
const NEGATED = /\b(?:not|never)\b|n't\b/iu;

/** The clauses of `text` that ask for a message again. */
function asksAgain(text: string): string[] {
  return text
    .split(/[.;:!?](?:\s|$)/u)
    .filter((clause) => ASKS_AGAIN.test(clause) && !NEGATED.test(clause));
}

/** The text of every string and template literal of a source, a template's parts joined. */
function literals(path: string): string[] {
  const source = ts.createSourceFile(
    path,
    readFileSync(resolve(repository, path), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) found.push(node.text);
    else if (ts.isTemplateExpression(node))
      found.push(
        [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join("…"),
      );
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("the Stop hold contract (ADR-0770)", () => {
  it("tells an ask for the message again from a statement that forbids one", () => {
    expect(
      asksAgain(
        "Put it right before you end, for example by writing the message again as the rule asks.",
      ),
    ).toHaveLength(1);
    expect(
      asksAgain("For each promise with no record: or write the message again without the promise."),
    ).toHaveLength(1);
    expect(asksAgain("Restate your answer in Korean.")).toHaveLength(1);
    expect(asksAgain(HELD_MESSAGE_SHOWN)).toEqual([]);
    expect(asksAgain("Writing the name again without `@` does not take it back.")).toEqual([]);
  });

  it("has no hold source that asks for the message again", () => {
    const asks = HOLD_SOURCES.flatMap((path) =>
      literals(path).flatMap((text) => asksAgain(text).map((clause) => `${path}: ${clause}`)),
    );
    expect(asks).toEqual([]);
  });

  it("joins every block with the shown message said once, at the end", () => {
    expect(joinStopBlocks()).toBeNull();
    expect(joinStopBlocks(null, null)).toBeNull();
    expect(joinStopBlocks("names", null)).toBe(`names\n\n${HELD_MESSAGE_SHOWN}`);
    expect(joinStopBlocks("names", "steps")).toBe(`names\n\nsteps\n\n${HELD_MESSAGE_SHOWN}`);
    // A block joined once already, as the first Stop joins the judgment's hold to the others.
    const joined = joinStopBlocks(joinStopBlocks("names", "steps"), "the judgment's hold");
    expect(joined).toBe(`names\n\nsteps\n\nthe judgment's hold\n\n${HELD_MESSAGE_SHOWN}`);
    expect(joined!.split(HELD_MESSAGE_SHOWN)).toHaveLength(2);
    expect(joinStopBlocks(HELD_MESSAGE_SHOWN)).toBeNull();
  });

  it("asks only for actions in every kind of turn judgment hold", () => {
    const rule = (ruleId: string) => ({
      ruleId,
      kind: "message" as const,
      index: 0,
      quote: `Broke ${ruleId}.`,
      judgmentDigest: "sha256:judgment",
      checkDigest: "sha256:check",
    });
    const ruleText = new Map([
      ["rule_language", { text: "Owner rule rule_language:\n# The conversation is Korean." }],
      ["rule_other", { text: "Owner rule rule_other:\n# No TODO marker." }],
    ]);
    const kinds = {
      owner: [rule("rule_other")],
      promise: [rule(TURN_PROMISE_REQUIREMENT_ID)],
      both: [rule("rule_other"), rule(TURN_PROMISE_REQUIREMENT_ID)],
    };
    for (const [kind, violations] of Object.entries(kinds)) {
      const own = turnJudgmentHoldText([{ earlierTurnEndedAt: null, violations, ruleText }]);
      const earlier = turnJudgmentHoldText([
        { earlierTurnEndedAt: "2026-12-08T00:00:00.000Z", afterHold: true, violations, ruleText },
      ]);
      for (const text of [own, earlier]) {
        expect(text, kind).not.toBeNull();
        expect(asksAgain(text!), kind).toEqual([]);
        // The stop says the message is shown once, when every block is joined.
        expect(joinStopBlocks(text)!.split(HELD_MESSAGE_SHOWN), kind).toHaveLength(2);
      }
    }
    expect(
      turnJudgmentHoldText([{ earlierTurnEndedAt: null, violations: [], ruleText }]),
    ).toBeNull();
  });
});
