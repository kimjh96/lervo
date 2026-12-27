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

/** The modules that give a `Stop` its answer: the hook, and the decision whose blocks it joins. */
const STOP_ENTRIES = ["terminal-stop-hook.ts", "terminal-stop-decision.ts"];

/** The CLI modules a source imports directly. */
function directImports(name: string): string[] {
  const text = readFileSync(resolve(cliSource, name), "utf8");
  return [...text.matchAll(/from "\.\/([\w-]+)\.js"/gu)].map((match) => `${match[1]}.ts`);
}

/**
 * Every source whose strings a `Stop` hold carries: the stop entries and each module they import
 * directly, such as a worker's block in the hook itself, each `*-stop.ts` module, and the modules
 * that write a block's text one import further.
 */
const HOLD_SOURCES = [
  ...new Set([
    ...STOP_ENTRIES,
    ...STOP_ENTRIES.flatMap(directImports),
    ...readdirSync(cliSource).filter((name) => name.endsWith("-stop.ts")),
    "turn-judgment-hold-text.ts",
    "reconciliation-message.ts",
    "written-break-words.ts",
    // ADR-0854: a tool call denied for the words before it holds those shown words the same way.
    "rule-send-back-delivery.ts",
  ]),
]
  .sort()
  .map((name) => `apps/cli/src/${name}`)
  .concat("packages/repository-knowledge/src/document-freshness-turn-end.ts");

/**
 * An ask for words again: write, send, or say, then again or over; or repeat, restate, rewrite,
 * or resend.
 */
const ASKS_AGAIN =
  /\b(?:writ(?:e|es|ing|ten)|send(?:s|ing)?|say(?:s|ing)?)\b[^.;:!?]*\b(?:again|over)\b|\b(?:repeat|restat|rewrit|resend|re-send|re-writ)\w*/giu;
/**
 * A not or never right before the ask, at most one word between, forbids it, as in
 * `HELD_MESSAGE_SHOWN`; one elsewhere in the clause, as in "again, not in another", does not.
 */
const NEGATES_NEXT = /(?:\b(?:not|never)|n't)\s+(?:\w+\s+)?$/iu;

/**
 * ADR-0878: an ask for words after the actions, which stand below the answer: end the turn saying
 * something, mention an agent, or add a short line or a brief sentence. Only the closing text asks
 * for the one line a provider wants at a turn's end (ADR-0985).
 */
const ASKS_WORDS =
  /\bend(?:s|ing)? (?:your|the|its) turn (?:by )?saying\b|\bmention\b[^.;:!?]*\bwith\b|\b(?:add|write|leave)(?:s|ing)? (?:a|one) (?:short |brief )?(?:line|sentence)\b|\b(?:one|a) (?:short|brief) (?:line|sentence)\b/giu;

/** The clauses of `text` that ask for words after the actions, unless a not right before forbids it. */
function asksWords(text: string): string[] {
  return text
    .split(/[.;:!?](?:\s|$)/u)
    .filter((clause) =>
      [...clause.matchAll(ASKS_WORDS)].some(
        (ask) => !NEGATES_NEXT.test(clause.slice(0, ask.index)),
      ),
    );
}

/** The clauses of `text` that ask for a message again. */
function asksAgain(text: string): string[] {
  return text
    .split(/[.;:!?](?:\s|$)/u)
    .filter((clause) =>
      [...clause.matchAll(ASKS_AGAIN)].some(
        (ask) => !NEGATES_NEXT.test(clause.slice(0, ask.index)),
      ),
    );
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
    // A negation elsewhere in the clause leaves the ask standing.
    expect(
      asksAgain(
        "Put it right by writing the message again in the conversation's language, not in another.",
      ),
    ).toHaveLength(1);
    expect(asksAgain("If the turn did not end, write your last message again.")).toHaveLength(1);
    expect(asksAgain(HELD_MESSAGE_SHOWN)).toEqual([]);
    expect(asksAgain("Never send it again.")).toEqual([]);
    expect(asksAgain("Do not ever repeat it.")).toEqual([]);
  });

  it("has no hold source that asks for the message again", () => {
    // The hook writes a worker's block itself, and the decision takes each block it joins from
    // a module it imports directly.
    expect(HOLD_SOURCES).toEqual(
      expect.arrayContaining([
        "apps/cli/src/terminal-stop-hook.ts",
        "apps/cli/src/text-handoff-stop.ts",
        "apps/cli/src/next-steps-stop.ts",
        "apps/cli/src/turn-judgment-ask.ts",
        "apps/cli/src/conversation-turn-reconciliation.ts",
        "apps/cli/src/terminal-freshness-turn-end.ts",
      ]),
    );
    const asks = HOLD_SOURCES.flatMap((path) =>
      literals(path).flatMap((text) => asksAgain(text).map((clause) => `${path}: ${clause}`)),
    );
    expect(asks).toEqual([]);
  });

  it("tells an ask for words after the actions from one that asks for an action", () => {
    expect(asksWords("End your turn saying what waits on these paths.")).toHaveLength(1);
    expect(asksWords("Mention @Arin with the change you need.")).toHaveLength(1);
    expect(asksWords("Then add a brief sentence on what you did.")).toHaveLength(1);
    expect(
      asksWords("End with nothing more, or with one short line on what you did."),
    ).toHaveLength(1);
    expect(asksWords("Give @Arin the change you need with `lervo work assign`.")).toEqual([]);
    expect(asksWords(HELD_MESSAGE_SHOWN)).toHaveLength(1);
  });

  it("has no hold source but the closing text that asks for words after the actions", () => {
    const asks = HOLD_SOURCES.flatMap((path) =>
      literals(path)
        .filter((text) => text !== HELD_MESSAGE_SHOWN)
        .flatMap((text) => asksWords(text).map((clause) => `${path}: ${clause}`)),
    );
    expect(asks).toEqual([]);
  });

  it("asks for one short line that holds nothing the owner must read (ADR-0985)", () => {
    // ADR-0878 asked for no words at all. Claude Code then asked for visible output in 125 of 180
    // held turns, one more model call each, and words stood below the answer in all 180.
    expect(HELD_MESSAGE_SHOWN).not.toMatch(/\bwithout any more words\b|\bnothing more\b/u);
    expect(HELD_MESSAGE_SHOWN).toMatch(/\bend with one short line\b/u);
    expect(HELD_MESSAGE_SHOWN).toMatch(/\bstays the answer\b/u);
    expect(HELD_MESSAGE_SHOWN).toMatch(/\bput nothing in it that the owner must read\b/u);
    expect(HELD_MESSAGE_SHOWN).toContain("`lervo work ask --to owner`");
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
    const standing = () => "in_force" as const;
    const kinds = {
      owner: [rule("rule_other")],
      promise: [rule(TURN_PROMISE_REQUIREMENT_ID)],
      both: [rule("rule_other"), rule(TURN_PROMISE_REQUIREMENT_ID)],
    };
    for (const [kind, violations] of Object.entries(kinds)) {
      const own = turnJudgmentHoldText([
        { earlierTurnEndedAt: null, violations, ruleText, standing },
      ]);
      const earlier = turnJudgmentHoldText([
        {
          earlierTurnEndedAt: "2026-12-08T00:00:00.000Z",
          afterHold: true,
          violations,
          ruleText,
          standing,
        },
      ]);
      for (const text of [own, earlier]) {
        expect(text, kind).not.toBeNull();
        expect(asksAgain(text!), kind).toEqual([]);
        // The stop says the message is shown once, when every block is joined.
        expect(joinStopBlocks(text)!.split(HELD_MESSAGE_SHOWN), kind).toHaveLength(2);
      }
    }
    expect(
      turnJudgmentHoldText([{ earlierTurnEndedAt: null, violations: [], ruleText, standing }]),
    ).toBeNull();
  });
});
