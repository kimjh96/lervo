// ADR-0719: a session-start handler that carries one part of the owner rules that apply to every
// action and, after them, of the rules for the files the session last wrote (ADR-0970) and the actions
// it took (ADR-1078). A provider takes each hook answer into the model's context whole only up to
// its own limit, Claude Code's being 10,000 characters per handler, so the set is split into
// whole-rule parts and each part has its own handler. A handler reads only owner rules; it calls no model,
// asks no context server, and runs under no deadline that could drop its part. It leaves the rules
// it printed as evidence, and only that evidence counts them as delivered.
import {
  partsToComeLine,
  REPOSITORY_RULE_PART_HANDLERS,
  repositoryRulePartCharacters,
  repositoryRulePartHeading,
  repositoryRuleSetSplit,
  repositoryRuleTooLongLine,
  type RepositoryRuleSetRule,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import { HOOK_NO_ANSWER } from "@lervo/adapter-contract";
import { terminalTranscriptPosition } from "@lervo/repository-knowledge-runtime";

import { knowledgeVersionLine } from "./knowledge-version-line.js";
import { rulePartHandlersAt } from "./session-running-handlers.js";
import type { ParsedSessionStartInput } from "./terminal-hook-contract.js";
import { knowledgeReading } from "./terminal-knowledge-reading.js";
import {
  loadRepositoryRuleSet,
  type LoadedRepositoryRuleSet,
} from "./terminal-repository-rule-set.js";
import { writeRulePartEvidence, type RulePartEvidenceRule } from "./terminal-rule-part-evidence.js";
import { readSessionPromptEvidence } from "./session-prompt-evidence.js";
import { dueRulesAtStart, type DueRulesAtStart } from "./terminal-due-rules-at-start.js";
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

/** What one part prints: its texts in order, and the rules among them. */
interface PrintedPart {
  texts: string[];
  rules: RepositoryRuleSetRule[];
}

const partText = (texts: readonly string[]) => texts.join("\n\n");

/**
 * The rules due again in whole-rule parts of their own, each group led by what it covers wherever
 * it starts or goes on. Groups share a part, so that a short one costs no handler of its own. A
 * rule too long for a part is left out: it comes as it does without this start.
 */
function dueParts(due: readonly DueRulesAtStart[], characterLimit: number): PrintedPart[] {
  const room = repositoryRulePartCharacters(characterLimit);
  const parts: PrintedPart[] = [];
  for (const { cover, rules } of due) {
    let led: PrintedPart | null = null;
    for (const rule of rules) {
      if (partText([cover, rule.block]).length > room) continue;
      const last = parts.at(-1);
      const texts = last !== undefined && last === led ? [rule.block] : [cover, rule.block];
      if (last !== undefined && partText([...last.texts, ...texts]).length <= room) {
        last.texts.push(...texts);
        last.rules.push(rule);
        led = last;
      } else {
        led = { texts: [cover, rule.block], rules: [rule] };
        parts.push(led);
      }
    }
  }
  return parts;
}

/** What part 1 says of rules this start could not give back; later tool calls bring them. */
const DUE_RULES_FAILED =
  "Lervo could not bring back the rules for the files this session last wrote and the acts it took at this start (written_rules_failed); they come with your next tool calls, or before the act they cover.";

/**
 * Part `part` (1-based) of the set, then of the rules `due` again, or no text when there are fewer
 * parts. Part 1 also names the rules no hook answer holds whole, rules that could
 * not be read, and a set Lervo could not check against the store; the part of the last of the
 * `handlers` that run says how many parts the first tool calls bring.
 */
export function repositoryRulePart(
  loaded: LoadedRepositoryRuleSet,
  part: number,
  characterLimit: number,
  due: readonly DueRulesAtStart[] | "failed" = [],
  handlers: number = REPOSITORY_RULE_PART_HANDLERS,
): RulePart {
  const { set } = loaded;
  const first = part === 1;
  const dueNote = first && due === "failed" ? DUE_RULES_FAILED : "";
  if (set === null) {
    const missed = [notDelivered(loaded.miss ?? "unbuildable"), dueNote];
    return { text: first ? missed.filter((note) => note !== "").join("\n\n") : null, rules: [] };
  }
  const { parts: everyAction, tooLong } = repositoryRuleSetSplit(
    set.rules,
    repositoryRulePartCharacters(characterLimit),
  );
  const parts: PrintedPart[] = [
    ...everyAction.map((rules, index) => ({
      texts: [
        repositoryRulePartHeading(index + 1, everyAction.length),
        ...rules.map((rule) => rule.block),
      ],
      rules,
    })),
    ...dueParts(due === "failed" ? [] : due, characterLimit),
  ];
  const printed = parts[part - 1];
  const named = first ? tooLong : [];
  const notes = [
    repositoryRuleTooLongLine(named.map((rule) => rule.ruleId)),
    first && set.unreadable.length > 0
      ? `Owner rules Lervo could not read, so not shown here: ${set.unreadable.join(", ")}; \`lervo knowledge rules show <rule-id>\` tries again.`
      : "",
    first && loaded.miss === "unchecked"
      ? "Lervo could not check these rules against its store; `lervo knowledge rules` reads the current set."
      : "",
    dueNote,
    part === handlers && parts.length > part ? partsToComeLine(parts.length - part) : "",
  ].filter((note) => note !== "");
  if (printed === undefined && notes.length === 0) return { text: null, rules: [] };
  const evidence = (entry: { ruleId: string; contentHash: string }, isNamed: boolean) => ({
    ruleId: entry.ruleId,
    contentHash: entry.contentHash,
    named: isNamed,
  });
  return {
    text: [knowledgeVersionLine(set), ...(printed?.texts ?? []), ...notes].join("\n\n"),
    rules: [
      ...(printed?.rules ?? []).map((rule) => evidence(rule, false)),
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
  input: Pick<ParsedSessionStartInput, "providerSessionId" | "source" | "transcriptPath">,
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
    const [loaded, due, installed] = await Promise.all([
      loadRepositoryRuleSet({
        evidenceRoot: roots.evidenceRoot,
        executionRoot: roots.executionRoot,
        hook: "SessionStart",
        now,
        record: part === 1,
      }),
      dueRulesAtStart({
        ...roots,
        provider,
        providerSessionId: input.providerSessionId,
        now,
      }).catch(() => "failed" as const),
      rulePartHandlersAt(
        {
          provider,
          evidenceRoot: roots.evidenceRoot,
          executionRoot: roots.executionRoot,
          source: input.source,
          providerSessionId: input.providerSessionId,
        },
        environment,
      ),
    ]);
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
      due,
      // This handler runs, so settings that show none come from a place Lervo does not read.
      installed === 0 ? undefined : installed,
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
