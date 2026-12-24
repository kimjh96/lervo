// Whose decision retiring an owner rule is. A rule is the owner's, so only the owner's words take
// it out of force: an agent quotes the owner's message that asks for it, the quote must be in a
// message the owner sent in the app, and an independent check must agree that those words end the
// rule. Only a person at an interactive terminal retires one without a quote, after confirming it.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  GENERATED_DURABLE_INSTRUCTION_DIRECTORY,
  sha256,
  type GroundedDurableInstruction,
} from "@lervo/repository-knowledge";
import { findOwnerTurns, ownerQuoteRefusal } from "@lervo/repository-knowledge-runtime";

import { CommandFailure } from "./command-error-output.js";
import type { CrossCheckDurableInstruction } from "./durable-instruction-cross-check.js";
import { quoteRefusalSentence } from "./durable-instruction-owner-words.js";
import type { TerminalConfirmation } from "./terminal-confirmation.js";

/** What the cross-check is asked to agree to: that the owner's words end the rule. */
function retirement(title: string): GroundedDurableInstruction {
  return {
    disposition: "canonical",
    speechAct: "directive",
    authority: "explicit_user",
    durability: "repository",
    operation: "remove",
    scope: { kind: "repository", paths: [] },
    title: `Retire: ${title}`,
    statement: `The owner rule "${title}" no longer applies; retire it.`,
    exceptions: [],
    risk: "high",
    conflict: "none",
    confidence: "high",
    reasonIds: ["owner_retires_rule"],
  };
}

/**
 * Throws unless the owner's own words, or the owner at a terminal, retire this rule. Returns the
 * sha256 digest of each owner message that does, as a store change names its evidence; none for
 * a person's yes at a terminal. `ruleText` is the rule as the store holds it; without it the rule
 * file is read.
 */
export async function confirmOwnerRetires(input: {
  repositoryRoot: string;
  ruleId: string;
  ruleText?: string | null;
  ownerWords: readonly string[];
  provider: "codex" | "claude" | undefined;
  now: Date;
  confirm: TerminalConfirmation;
  crossCheck: CrossCheckDurableInstruction | undefined;
}): Promise<string[]> {
  const path = `${GENERATED_DURABLE_INSTRUCTION_DIRECTORY}/${input.ruleId}.md`;
  const text =
    input.ruleText !== undefined
      ? input.ruleText
      : await readFile(resolve(input.repositoryRoot, path), "utf8").catch(() => null);
  // A missing rule is reported by the retirement itself.
  if (text === null) return [];
  if (input.ownerWords.length === 0) {
    const answer = await input.confirm(
      `Retire owner rule ${input.ruleId} as your own decision? Type yes to confirm: `,
    );
    if (answer === true) return [];
    if (answer === false) throw new Error("The retirement was not confirmed. Nothing changed.");
    throw new CommandFailure(
      "owner_words_missing",
      "An owner rule is retired only by the owner's words. Quote the owner's sentences that ask for it, word for word, with --owner-words. Nothing changed.",
    );
  }
  const turns = await findOwnerTurns(input.repositoryRoot, input.ownerWords, input.now);
  if (turns === null) {
    const reasonId = await ownerQuoteRefusal(input.repositoryRoot, input.ownerWords, input.now);
    throw new CommandFailure(reasonId, `${quoteRefusalSentence(reasonId)} Nothing changed.`);
  }
  if (input.provider === undefined || input.crossCheck === undefined)
    throw new Error("Retiring with the owner's words requires --provider codex or claude.");
  const title = /^# (.+)$/mu.exec(text)?.[1]?.trim() ?? input.ruleId;
  let verdict: string;
  try {
    verdict = (
      await input.crossCheck({
        provider: input.provider,
        ownerText: turns.map((turn) => turn.turn).join("\n\n"),
        precedingAgentTurn: turns.at(-1)!.precedingAgentTurn,
        ownerQuotes: input.ownerWords,
        replaces: [{ path, text }],
        instruction: retirement(title),
      })
    ).verdict;
  } catch {
    throw new CommandFailure(
      "cross_check_unavailable",
      "The independent check could not run, so the rule stays in force. Nothing changed.",
    );
  }
  if (verdict !== "agree")
    throw new CommandFailure(
      "cross_check_disagreed",
      "The independent check did not agree that the owner's words retire this rule, so it stays in force. Nothing changed.",
    );
  return turns.map((turn) => sha256(turn.turn));
}
