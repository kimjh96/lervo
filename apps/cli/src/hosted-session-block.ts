// ADR-0728: the session block a hosted launch appends to the provider's system prompt. It holds
// every owner rule in force with no narrower scope, in full, from the set ADR-0719's hooks read,
// then the agent's owner instructions and defaults, then the room guide, which is the same at every
// start (ADR-0919). Its first line
// names only the two digests, never the knowledge version: the version moves without any rule
// changing, and a changed system prompt makes the provider cache the whole conversation again.
import { KNOWLEDGE_STORE_EMPTY_HOST_NOTICE, sha256 } from "@lervo/repository-knowledge";

import { roomGuideDigest } from "./room-guide.js";
import type { LoadedRepositoryRuleSet } from "./terminal-repository-rule-set.js";

/** One rule the block carries in full, by the content hash it was written at. */
export interface SessionBlockRule {
  readonly ruleId: string;
  readonly contentHash: string;
}

export interface SessionBlock {
  readonly text: string;
  /** The rules carried in full; empty when the set could not be read or built. */
  readonly rules: readonly SessionBlockRule[];
  /** The digest of the carried set, or null when there was none to carry. */
  readonly ruleSetDigest: string | null;
  /** The digest of the instruction text, which the room block compares before leaving it out. */
  readonly instructionsDigest: string;
  /** The room guide's digest, which the room text compares likewise; null without a guide. */
  readonly guideDigest: string | null;
  /** What the guide adds to the text, its separator included. */
  readonly guideCharacters: number;
  /** How many instructions the block carries. */
  readonly instructions: number;
  /** Each carried rule's delivered length, for the size notice. */
  readonly ruleCharacters: readonly { readonly ruleId: string; readonly characters: number }[];
}

/** The digest of an agent's instruction text as the room block prints it; none is the empty text. */
export function sessionInstructionsDigest(text: string | null): string {
  return sha256(text ?? "");
}

/** The digest of the rules a block carries: which rules, at which content, and which it could not read. */
function ruleSetDigest(loaded: LoadedRepositoryRuleSet): string | null {
  const { set } = loaded;
  if (set === null) return null;
  return sha256(
    JSON.stringify({
      rules: set.rules.map((rule) => [rule.ruleId, rule.contentHash]),
      unreadable: set.unreadable,
    }),
  );
}

const SEPARATOR = "\n\n";

const HEADING =
  "Owner rules that apply to every action, in full. They hold for every reply and action in this session. When one changes or no longer applies, Lervo says so in the conversation, and what it says there wins.";

function notDelivered(reason: string): string {
  return `Lervo could not build the owner rules that apply to every action (${reason}), so this block carries none of them. Read them all with \`lervo knowledge rules\` and \`lervo knowledge rules show <rule-id>\` before you act.`;
}

/**
 * The block for a launch, or null when it would carry nothing: no rule, nothing to say about the
 * set, and no instruction. A set that could not be read or built is said so, never sent in part.
 */
export function sessionBlock(
  loaded: LoadedRepositoryRuleSet,
  instructionText: string | null,
  instructionCount: number,
  guideText: string | null = null,
): SessionBlock | null {
  const { set } = loaded;
  const digest = ruleSetDigest(loaded);
  const instructionsDigest = sessionInstructionsDigest(instructionText);
  const notes =
    set === null
      ? [notDelivered(loaded.miss ?? "unbuildable")]
      : [
          set.emptyHost ? KNOWLEDGE_STORE_EMPTY_HOST_NOTICE : "",
          set.unreadable.length > 0
            ? `Owner rules Lervo could not read, so not shown here: ${set.unreadable.join(", ")}; \`lervo knowledge rules show <rule-id>\` tries again.`
            : "",
          loaded.miss === "unchecked"
            ? "Lervo could not check these rules against its store; `lervo knowledge rules` reads the current set."
            : "",
        ].filter((note) => note !== "");
  const rules = set?.rules ?? [];
  if (rules.length === 0 && notes.length === 0 && instructionText === null && guideText === null)
    return null;
  const first = `Lervo session block: owner rules ${digest ?? "unavailable"}; instructions ${instructionsDigest}.`;
  return {
    text: [
      first,
      ...(rules.length === 0 ? [] : [HEADING, ...rules.map((rule) => rule.block)]),
      ...notes,
      ...(instructionText === null ? [] : [instructionText]),
      ...(guideText === null ? [] : [guideText]),
    ].join(SEPARATOR),
    rules: rules.map((rule) => ({ ruleId: rule.ruleId, contentHash: rule.contentHash })),
    ruleSetDigest: digest,
    instructionsDigest,
    guideDigest: guideText === null ? null : roomGuideDigest(guideText),
    guideCharacters: guideText === null ? 0 : SEPARATOR.length + guideText.length,
    instructions: instructionCount,
    ruleCharacters: rules.map((rule) => ({ ruleId: rule.ruleId, characters: rule.block.length })),
  };
}
