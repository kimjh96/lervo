// Issue #834, item 1: an owner rule the full rule folder refuses is held, not in force, and the
// person who recorded it is told so after the fact, with the limit and the rules counted against
// it, instead of the intake looking like success (ADR-0561 notice; ADR-0684 folder bound).
import { lstat, readdir } from "node:fs/promises";
import { resolve } from "node:path";

import { loadDecisionTaxonomy, recordEffectNotice } from "@lervo/project";
import {
  GENERATED_DURABLE_INSTRUCTION_DIRECTORY,
  generatedInstructionFolderLimit,
  type DurableInstructionCandidateInspection,
} from "@lervo/repository-knowledge";

import type { InstructionApplyFailure } from "./instruction-apply-failures.js";

/** The layout's refusal when the owner-rule folder holds its limit. */
export const INSTRUCTION_FOLDER_FULL_CODE = "document_directory_file_capacity_exceeded";

export interface GeneratedInstructionCapacity {
  /** The folder's direct-document limit: its bound, or narrower by repository policy (ADR-0684). */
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
    }).catch((error: NodeJS.ErrnoException) => {
      // No folder holds no rule; one that cannot be listed says nothing of its count.
      if (error.code === "ENOENT") return [];
      throw error;
    }),
  ]);
  return {
    limit: generatedInstructionFolderLimit(taxonomy.documentPolicy.capacity),
    ruleCount: entries.filter((entry) => entry.isFile() && /\.mdx?$/iu.test(entry.name)).length,
  };
}

/**
 * The folder's count and limit when the full folder holds a stored candidate, or null. Only a rule
 * that adds a file is held: one that updates its existing file, or replaces or removes a rule,
 * adds no file, so saying it is held would be a claim nothing shows.
 */
export async function instructionHeldAtIntake(
  repositoryRoot: string,
  candidate: Pick<DurableInstructionCandidateInspection, "targetPath" | "instruction">,
): Promise<GeneratedInstructionCapacity | null> {
  const { operation } = candidate.instruction;
  if (operation === "replace" || operation === "remove") return null;
  const targetExists = await lstat(resolve(repositoryRoot, candidate.targetPath)).then(
    () => true,
    () => false,
  );
  if (targetExists) return null;
  const capacity = await generatedInstructionCapacity(repositoryRoot);
  return capacity.ruleCount >= capacity.limit ? capacity : null;
}

/** The sentence every surface uses for a rule the full folder holds back. */
export function instructionHeldSentence(
  capacity: GeneratedInstructionCapacity,
  candidateId: string,
): string {
  return `Held, not in force: the owner-rule folder holds ${capacity.ruleCount} rules against its limit of ${capacity.limit} (list them with lervo knowledge rules). It applies once a rule leaves the folder (lervo knowledge instruction retire <rule-id>), or withdraw it with lervo knowledge instruction withdraw ${candidateId}.`;
}

/**
 * #834: the failure with when its folder-full hold began. A hold begins when a refusal's code
 * becomes the folder-full code, whatever failed before; it continues while the code stays.
 */
export function withCapacityHold(
  prior: InstructionApplyFailure | undefined,
  failure: InstructionApplyFailure,
): InstructionApplyFailure {
  if (failure.code !== INSTRUCTION_FOLDER_FULL_CODE) return failure;
  const since =
    prior?.code === INSTRUCTION_FOLDER_FULL_CODE
      ? (prior.capacityHoldSince ?? failure.lastFailedAt)
      : failure.lastFailedAt;
  return { ...failure, capacityHoldSince: since };
}

/**
 * Records a learned-notice line for a hold. Its ID names the hold, so the cycles a hold continues
 * through add nothing; a failed write is retried at the hold's next attempt. Its time is the
 * cycle that observed the hold, so a notice shown before the hold began never hides it. The
 * journal keeps the newest 64 notices, so a hold that outlasts its line is reported again.
 */
export async function noticeInstructionCapacityHold(input: {
  repositoryRoot: string;
  candidate: DurableInstructionCandidateInspection;
  failure: InstructionApplyFailure;
}): Promise<void> {
  const since = input.failure.capacityHoldSince;
  if (input.failure.code !== INSTRUCTION_FOLDER_FULL_CODE || since === undefined) return;
  const capacity = await generatedInstructionCapacity(input.repositoryRoot);
  const title = input.candidate.instruction.title ?? input.candidate.ruleId;
  await recordEffectNotice(input.repositoryRoot, {
    noticeId: `owner_rule_held:${input.candidate.candidateId}:${since}`,
    occurredAt: input.failure.lastFailedAt,
    effect: "owner_rule_hold_at_folder_limit",
    targets: [input.candidate.candidateId, input.candidate.ruleId],
    // The learned notice is one 480-byte line, so its reason stays short; attention has the rest.
    reason: `"${title}" is held, not in force: the owner-rule folder holds ${capacity.ruleCount} rules against its limit of ${capacity.limit}`,
    crossCheck: { reviewers: [], verdict: "layout_refused" },
    undo: `lervo knowledge instruction withdraw ${input.candidate.candidateId}`,
  });
}
