// ADR-0719: a session-start handler that carries one part of the owner rules that apply to every
// action. A provider takes each hook answer into the model's context whole only up to its own
// limit, Claude Code's being 10,000 characters per handler, so the set is split into whole-rule
// parts and each part has its own handler. A handler reads only the built set; it calls no model,
// asks no context server, and runs under no deadline that could drop its part. It leaves the rules
// it printed as evidence, and only that evidence counts them as delivered.
import {
  REPOSITORY_RULE_PART_HANDLERS,
  repositoryRulePartCharacters,
  repositoryRulePartHeading,
  repositoryRuleSetSplit,
  repositoryRuleTooLongLine,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import { HOOK_NO_ANSWER } from "@lervo/adapter-contract";
import { terminalTranscriptPosition } from "@lervo/repository-knowledge-runtime";

import { knowledgeVersionLine } from "./knowledge-version-line.js";
import type { ParsedSessionStartInput } from "./terminal-hook-contract.js";
import { knowledgeReading } from "./terminal-knowledge-reading.js";
import {
  loadRepositoryRuleSet,
  type LoadedRepositoryRuleSet,
} from "./terminal-repository-rule-set.js";
import { writeRulePartEvidence, type RulePartEvidenceRule } from "./terminal-rule-part-evidence.js";
import { readSessionPromptEvidence } from "./session-prompt-evidence.js";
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
    ? HOOK_NO_ANSWER
    : `${JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: text } })}\n`;

function notDelivered(reason: string): string {
  return `Lervo could not deliver the owner rules that apply to every action (${reason}). Read them all with \`lervo knowledge rules\` and \`lervo knowledge rules show <rule-id>\` before you act.`;
}

/** What one part prints, and the rules it carries in full or names by ID. */
export interface RulePart {
  text: string | null;
  rules: RulePartEvidenceRule[];
}

/**
 * Part `part` (1-based) of the set, or no text when the set has fewer parts. Part 1 also names the
 * rules no hook answer holds whole, rules that could not be read, and a set Lervo could not check
 * against the store; the last handler's part says how many parts the first tool call brings.
 */
export function repositoryRulePart(
  loaded: LoadedRepositoryRuleSet,
  part: number,
  characterLimit: number,
): RulePart {
  const { set } = loaded;
  if (set === null)
    return { text: part === 1 ? notDelivered(loaded.miss ?? "unbuildable") : null, rules: [] };
  const { parts, tooLong } = repositoryRuleSetSplit(
    set.rules,
    repositoryRulePartCharacters(characterLimit),
  );
  const rules = parts[part - 1];
  const first = part === 1;
  const named = first ? tooLong : [];
  const notes = [
    repositoryRuleTooLongLine(named.map((rule) => rule.ruleId)),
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
  if (rules === undefined && notes.length === 0) return { text: null, rules: [] };
  const evidence = (entry: { ruleId: string; contentHash: string }, isNamed: boolean) => ({
    ruleId: entry.ruleId,
    contentHash: entry.contentHash,
    named: isNamed,
  });
  return {
    text: [
      knowledgeVersionLine(set),
      ...(rules === undefined
        ? []
        : [repositoryRulePartHeading(part, parts.length), ...rules.map((rule) => rule.block)]),
      ...notes,
    ].join("\n\n"),
    rules: [
      ...(rules ?? []).map((rule) => evidence(rule, false)),
      ...named.map((rule) => evidence(rule, true)),
    ],
  };
}

/**
 * ADR-0728: the set without the rules the session's system prompt holds at their current content,
 * when the hook's environment names the launch that put them there. A rule that changed since,
 * and every rule of a session without such a launch, stays in the set.
 */
export function withoutLaunchCarried(
  loaded: LoadedRepositoryRuleSet,
  carried: readonly { ruleId: string; contentHash: string }[],
): LoadedRepositoryRuleSet {
  if (loaded.set === null || carried.length === 0) return loaded;
  const held = new Map(carried.map((rule) => [rule.ruleId, rule.contentHash]));
  return {
    ...loaded,
    set: {
      ...loaded.set,
      rules: loaded.set.rules.filter((rule) => held.get(rule.ruleId) !== rule.contentHash),
    },
  };
}

/**
 * Answers one part handler of a session start, then leaves what it printed as evidence. Only part
 * 1 records a miss, since every handler of the start finds the same one. A handler that fails says
 * so in the session when it is part 1, and leaves no evidence, so a later call sends its rules.
 */
export async function answerRulePart(
  io: Pick<CliIo, "cwd" | "stdout">,
  provider: TerminalIntegrationProvider,
  input: Pick<ParsedSessionStartInput, "providerSessionId" | "transcriptPath">,
  part: number,
  now: Date = new Date(),
  environment: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const reading = knowledgeReading(provider);
  if (reading === null) {
    io.stdout(HOOK_NO_ANSWER);
    return;
  }
  // Read first, as the base block's handler reads it: the transcript size names the start. Without
  // it no evidence is left, and later calls send the rules again.
  const position = await terminalTranscriptPosition(provider, input.transcriptPath).catch(
    () => null,
  );
  let answer: RulePart;
  let evidenceRoot: string | null = null;
  try {
    const roots = await resolveTerminalRoots(io.cwd);
    evidenceRoot = roots.evidenceRoot;
    const loaded = await loadRepositoryRuleSet({
      evidenceRoot: roots.evidenceRoot,
      executionRoot: roots.executionRoot,
      hook: "SessionStart",
      now,
      record: part === 1,
    });
    const launch = await readSessionPromptEvidence({
      evidenceRoot: roots.evidenceRoot,
      provider,
      providerSessionId: input.providerSessionId,
      environment,
    }).catch(() => null);
    answer = repositoryRulePart(
      withoutLaunchCarried(loaded, launch?.rules ?? []),
      part,
      reading.contextCharacterLimit,
    );
  } catch {
    answer = { text: part === 1 ? notDelivered("hook_failed") : null, rules: [] };
  }
  io.stdout(answerOf(answer.text));
  if (evidenceRoot !== null && position !== null)
    await writeRulePartEvidence({
      evidenceRoot,
      provider,
      providerSessionId: input.providerSessionId,
      transcriptOffset: position.offset,
      part,
      rules: answer.rules,
      now,
    }).catch(() => undefined);
}
