// ADR-0719: a session-start handler that carries one part of the owner rules that apply to every
// action. A provider takes each hook answer into the model's context whole only up to its own
// limit, Claude Code's being 10,000 characters per handler, so the set is split into whole-rule
// parts and each part has its own handler. A handler reads only the built set; it calls no model,
// asks no context server, and runs under no deadline that could drop its part.
import {
  REPOSITORY_RULE_PART_HANDLERS,
  repositoryRulePartCharacters,
  repositoryRulePartHeading,
  repositoryRuleSetParts,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";

import { knowledgeVersionLine } from "./knowledge-version-line.js";
import { knowledgeReading } from "./terminal-knowledge-hooks.js";
import {
  loadRepositoryRuleSet,
  type LoadedRepositoryRuleSet,
} from "./terminal-repository-rule-set.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";

/** Which part a session-start handler carries, from its `--rule-part` argument, or null. */
export function rulePartOf(value: string | undefined, event: string): number | null {
  if (value === undefined) return null;
  const part = /^[1-9]\d?$/u.test(value) ? Number(value) : Number.NaN;
  if (!(part >= 1 && part <= REPOSITORY_RULE_PART_HANDLERS))
    throw new Error(`--rule-part must be 1 to ${REPOSITORY_RULE_PART_HANDLERS}.`);
  if (event !== "SessionStart") throw new Error("Only a session start carries a rule part.");
  return part;
}

const answerOf = (text: string | null) =>
  text === null
    ? "{}\n"
    : `${JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: text } })}\n`;

function notDelivered(reason: string): string {
  return `Lervo could not deliver the owner rules that apply to every action (${reason}). Read them all with \`lervo knowledge rules\` and \`lervo knowledge rules show <rule-id>\` before you act.`;
}

/**
 * The text of part `part` (1-based) of the set, or null when the set has fewer parts. Part 1 also
 * names rules that could not be read and a set Lervo could not check against the store; the last
 * handler's part says how many parts the session's first tool call brings instead.
 */
export function repositoryRulePartText(
  loaded: LoadedRepositoryRuleSet,
  part: number,
  characterLimit: number,
): string | null {
  const { set } = loaded;
  if (set === null) return part === 1 ? notDelivered(loaded.miss ?? "unbuildable") : null;
  const parts = repositoryRuleSetParts(set.rules, repositoryRulePartCharacters(characterLimit));
  const rules = parts[part - 1];
  const first = part === 1;
  const notes = [
    first && set.unreadable.length > 0
      ? `Owner rules Lervo could not read, so not shown here: ${set.unreadable.join(", ")}; \`lervo knowledge rules show <rule-id>\` tries again.`
      : "",
    first && loaded.miss === "unchecked"
      ? "Lervo could not check these rules against its store; `lervo knowledge rules` reads the current set."
      : "",
    part === REPOSITORY_RULE_PART_HANDLERS && parts.length > part
      ? `${parts.length - part} more part${parts.length - part === 1 ? "" : "s"} of these rules come in full with your first tool call.`
      : "",
  ].filter((note) => note !== "");
  if (rules === undefined && notes.length === 0) return null;
  return [
    knowledgeVersionLine(set),
    ...(rules === undefined
      ? []
      : [repositoryRulePartHeading(part, parts.length), ...rules.map((rule) => rule.block)]),
    ...notes,
  ].join("\n\n");
}

/**
 * Answers one part handler of a session start. Only part 1 records a miss, since every handler of
 * the start finds the same one. A handler that fails says so in the session when it is part 1.
 */
export async function answerRulePart(
  io: Pick<CliIo, "cwd" | "stdout">,
  provider: TerminalIntegrationProvider,
  part: number,
  now: Date = new Date(),
): Promise<void> {
  const reading = knowledgeReading(provider);
  if (reading === null) {
    io.stdout("{}\n");
    return;
  }
  let text: string | null;
  try {
    const { evidenceRoot, executionRoot } = await resolveTerminalRoots(io.cwd);
    const loaded = await loadRepositoryRuleSet({
      evidenceRoot,
      executionRoot,
      hook: "SessionStart",
      now,
      record: part === 1,
    });
    text = repositoryRulePartText(loaded, part, reading.contextCharacterLimit);
  } catch {
    text = part === 1 ? notDelivered("hook_failed") : null;
  }
  io.stdout(answerOf(text));
}
