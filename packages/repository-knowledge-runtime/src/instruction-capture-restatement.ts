// ADR-0809: a rule that no longer agrees with a canonical section it cites is stated again from the
// owner's words it came from and the sections as they are now. The restatement takes the resident's
// own path for a submitted rule: it is assessed, cross-checked, and stored in place of the old rule,
// or held with a reason. The old rule stays in force, and is shown as diverged, until then.
import {
  GENERATED_DURABLE_INSTRUCTION_DIRECTORY,
  readCitedSections,
  type CitedSectionText,
  type GroundedDurableInstruction,
} from "@lervo/repository-knowledge";

import {
  enqueueInstructionCapture,
  type InstructionCaptureEnqueueResult,
  type QueuedInstructionCapture,
} from "./instruction-capture-queue.js";
import {
  readRuleSource,
  writeRuleSourceCitations,
  type RuleSource,
  type RuleSourceTurn,
} from "./instruction-capture-rule-source.js";

/**
 * Why a restatement settled without being stored, beside the cross-check's own disagreement. Each
 * holds the record visibly, and the old rule stays in force.
 */
export const RESTATEMENT_HOLD_REASONS = [
  /** The words and the sections as they are now gave the rule it already is. */
  "restatement_unchanged",
  /** The restated rule would stay beside the old one, such as one of another scope. */
  "restated_rule_not_replaced",
  /** The restated rule is one that was ended, which only new words of the owner's bring back. */
  "restates_inactive_rule",
  /** A section the words point to cannot be read now. */
  "cited_section_unreadable",
] as const;

export type RestatementHoldReason = (typeof RESTATEMENT_HOLD_REASONS)[number];

export function restatementHoldReason(outcome: unknown): RestatementHoldReason | null {
  return RESTATEMENT_HOLD_REASONS.find((reason) => reason === outcome) ?? null;
}

/**
 * Queues the restatement of a rule the check found diverged from its sections as they are now. The
 * hashes of those sections are part of the record's identity, so one divergence is queued once.
 */
export async function queueCitedRestatement(
  root: string,
  input: {
    source: RuleSource;
    sections: readonly CitedSectionText[];
    rule: { title: string; statement: string };
    now: Date;
  },
): Promise<InstructionCaptureEnqueueResult> {
  return enqueueInstructionCapture({
    repositoryRoot: root,
    source: input.source.messages.some((message) => message.via === "app")
      ? "conversation"
      : "terminal_prompt",
    provider: null,
    ownerTurn: input.source.ownerWords.join("\n\n"),
    precedingAgentTurn: null,
    retained: true,
    // The words are those the rule was stored from, checked as the owner's then.
    ownerVerified: true,
    // Held visibly, as a submitted rule is, when it settles without being stored.
    proposedRule: input.rule,
    citedSections: input.sections.map(({ path, heading, contentHash }) => ({
      path,
      heading,
      contentHash,
    })),
    restates: input.source.ruleId,
    now: input.now,
  });
}

/**
 * The prefix of the reason a diverged section carries when the resident will not restate the rule
 * itself: `restatement_<reason>` when the restatement could not be queued, and
 * `restatement_held_<reason>` when it settled without being stored. An agent restates or retires it.
 */
export const RESTATEMENT_REASON_PREFIX = "restatement_";

/** The outcomes after which the restated rule is no longer the one in force, or none is. */
const RESTATEMENT_SETTLED_OUTCOMES: readonly string[] = ["instruction_candidate", "covered"];

/**
 * Leaves on the rule a restatement restates why it settled without being stored or applied, so its divergence
 * no longer reads as the resident's to restate. Nothing is written for a stored restatement or when
 * no section of the rule is shown as diverged now.
 */
export async function markRestatementHeld(
  root: string,
  capture: Pick<QueuedInstructionCapture, "restates">,
  input: { outcome: string; reasonId: string | null },
): Promise<void> {
  if (capture.restates === undefined || RESTATEMENT_SETTLED_OUTCOMES.includes(input.outcome))
    return;
  const source = await readRuleSource(root, capture.restates);
  const sections = source?.citedSections ?? [];
  if (source === null || !sections.some((section) => section.diverged !== undefined)) return;
  const marker = `${RESTATEMENT_REASON_PREFIX}held_${input.reasonId ?? input.outcome}`;
  await writeRuleSourceCitations(
    root,
    source,
    sections.map((section) =>
      section.diverged === undefined
        ? section
        : {
            ...section,
            diverged: {
              ...section.diverged,
              reasonIds: [...new Set([...section.diverged.reasonIds, marker])],
            },
          },
    ),
    { failedAt: source.citedJudgmentFailedAt },
  );
}

/** The rule a restatement replaces, with the source its words came from. */
export interface RestatedRule {
  ruleId: string;
  path: string;
  text: string;
  /** Null when this Mac no longer keeps who said the rule. */
  source: RuleSource | null;
}

/**
 * What a record's citations hold when it settles: `none` for a record that cites nothing, `ready`
 * with the sections as they are now and the rule it restates, `unreadable` when a section cannot be
 * read now, and `out_of_force` when the rule it restates is no longer in force, so there is nothing
 * left to restate.
 */
export type CaptureCitations =
  | { status: "none" }
  | { status: "ready"; sections: CitedSectionText[]; restates: RestatedRule | null }
  | { status: "unreadable" }
  | { status: "out_of_force" };

export async function readCaptureCitations(
  root: string,
  capture: QueuedInstructionCapture,
  readRule: (path: string) => Promise<string | null>,
): Promise<CaptureCitations> {
  if (capture.citedSections === undefined) return { status: "none" };
  let restates: RestatedRule | null = null;
  if (capture.restates !== undefined) {
    const path = `${GENERATED_DURABLE_INSTRUCTION_DIRECTORY}/${capture.restates}.md`;
    const text = await readRule(path);
    if (text === null) return { status: "out_of_force" };
    restates = {
      ruleId: capture.restates,
      path,
      text,
      source: await readRuleSource(root, capture.restates),
    };
  }
  const read = await readCitedSections(root, capture.citedSections);
  if (read.status === "refused") return { status: "unreadable" };
  return { status: "ready", sections: read.sections, restates };
}

/**
 * The owner's messages a restatement rests on: those of the rule it restates, each said when it was,
 * so the restated rule is never taken for words said later than the rule it replaces.
 */
export function restatementTurns(
  source: RuleSource,
  capture: QueuedInstructionCapture,
): RuleSourceTurn[] {
  // The words are kept per message unless an agent quoted them; quotes stand for the whole text.
  const words = source.ownerWords.length === source.messages.length ? source.ownerWords : null;
  return source.messages.map((message, index) => ({
    ...message,
    turn: words?.[index] ?? capture.ownerTurn,
    precedingAgentTurn: null,
  }));
}

/** ADR-0809: the assessed rule declared as the replacement of the rule it restates. */
export function restatementOf(
  instruction: GroundedDurableInstruction,
  restates: RestatedRule,
): GroundedDurableInstruction {
  return {
    ...instruction,
    operation: "replace",
    replaces: [...new Set([...(instruction.replaces ?? []), restates.path])],
  };
}
