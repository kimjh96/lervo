// Issue #834, item 1: an owner rule the full rule folder refuses is held, not in force, and the
// person who recorded it is told so after the fact, with the limit and the rules counted against
// it, instead of the intake looking like success (ADR-0561 notice; ADR-0684 folder bound).
import { readdir } from "node:fs/promises";
import { resolve } from "node:path";

import { loadDecisionTaxonomy, recordEffectNotice } from "@lervo/project";
import {
  GENERATED_DURABLE_INSTRUCTION_DIRECTORY,
  withGeneratedInstructionCapacity,
  type DurableInstructionCandidateInspection,
} from "@lervo/repository-knowledge";

import type { InstructionApplyFailure } from "./instruction-apply-failures.js";

/** The layout's refusal when the owner-rule folder holds its limit. */
export const INSTRUCTION_FOLDER_FULL_CODE = "document_directory_file_capacity_exceeded";

export interface GeneratedInstructionCapacity {
  /** The folder's direct-document limit: 64, or narrower by repository policy. */
  limit: number;
  /** Rule files the folder holds now. */
  ruleCount: number;
}

/** The folder's limit and the documents it holds now, counted as the layout counts them. */
export async function generatedInstructionCapacity(
  repositoryRoot: string,
): Promise<GeneratedInstructionCapacity> {
  const [taxonomy, entries] = await Promise.all([
    loadDecisionTaxonomy(repositoryRoot),
    readdir(resolve(repositoryRoot, GENERATED_DURABLE_INSTRUCTION_DIRECTORY), {
      withFileTypes: true,
    }).catch(() => []),
  ]);
  const folder = withGeneratedInstructionCapacity(taxonomy.documentPolicy.capacity).overrides.find(
    (item) => item.scopePath === GENERATED_DURABLE_INSTRUCTION_DIRECTORY,
  );
  return {
    limit: folder?.maxDirectDocuments ?? 64,
    ruleCount: entries.filter((entry) => entry.isFile() && /\.mdx?$/iu.test(entry.name)).length,
  };
}

/** The sentence every surface uses for a rule the full folder holds back. */
export function instructionHeldSentence(
  capacity: GeneratedInstructionCapacity,
  candidateId: string,
): string {
  return `Held, not in force: the owner-rule folder holds ${capacity.ruleCount} rules against its limit of ${capacity.limit} (list them with lervo knowledge rules). It applies once a rule leaves the folder (lervo knowledge instruction retire <rule-id>), or withdraw it with lervo knowledge instruction withdraw ${candidateId}.`;
}

/**
 * Records one learned-notice line per hold: when a candidate is first refused because the folder
 * is full. The notice ID carries the hold's first failure time, so a rule held again after it
 * once applied is reported again, and a hold that only continues is not.
 */
export async function noticeInstructionCapacityHold(input: {
  repositoryRoot: string;
  candidate: DurableInstructionCandidateInspection;
  failure: InstructionApplyFailure;
}): Promise<void> {
  if (input.failure.code !== INSTRUCTION_FOLDER_FULL_CODE) return;
  const capacity = await generatedInstructionCapacity(input.repositoryRoot);
  const title = input.candidate.instruction.title ?? input.candidate.ruleId;
  await recordEffectNotice(input.repositoryRoot, {
    noticeId: `owner_rule_held:${input.candidate.candidateId}:${input.failure.firstFailedAt}`,
    occurredAt: input.failure.firstFailedAt,
    effect: "owner_rule_hold_at_folder_limit",
    targets: [input.candidate.candidateId, input.candidate.ruleId],
    // The learned notice is one 480-byte line, so its reason stays short; attention has the rest.
    reason: `"${title}" is held, not in force: the owner-rule folder holds ${capacity.ruleCount} rules against its limit of ${capacity.limit}`,
    crossCheck: { reviewers: [], verdict: "layout_refused" },
    undo: `lervo knowledge instruction withdraw ${input.candidate.candidateId}`,
  });
}
