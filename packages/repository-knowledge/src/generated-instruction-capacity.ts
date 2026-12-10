// The layout capacity of the folder Lervo writes owner rules into (ADR-0684 as amended by
// ADR-0819, amending ADR-0620). The folder's bound is the generator contract, not the ordinary
// authored-directory default:
// - its output count is bounded by the obligations one context-quality observation carries
//   (`MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS`), the narrowest rule-count bound context still has,
// - it holds rule files only, at depth zero,
// - a rule that replaces an older one in its scope deletes the older file.
// No policy can widen it past that bound. A repository override for the folder can only narrow it.
import { GENERATED_INSTRUCTION_DIRECTORY } from "@lervo/context";
import type { RepositoryDocumentCapacityPolicy } from "@lervo/project";
import { MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS } from "@lervo/schemas";

/** The most rule files the layout admits into the owner-rule folder. */
const GENERATED_INSTRUCTION_FOLDER_CAPACITY = MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS;

/** The capacity policy with the generated owner-rule folder bounded by its generator contract. */
export function withGeneratedInstructionCapacity(
  policy: RepositoryDocumentCapacityPolicy,
): RepositoryDocumentCapacityPolicy {
  const declared = policy.overrides.find(
    (item) => item.scopePath === GENERATED_INSTRUCTION_DIRECTORY,
  );
  return {
    ...policy,
    overrides: [
      ...policy.overrides.filter((item) => item !== declared),
      {
        scopePath: GENERATED_INSTRUCTION_DIRECTORY,
        role: "generated_reference",
        maxDirectDocuments: Math.min(
          declared?.maxDirectDocuments ?? GENERATED_INSTRUCTION_FOLDER_CAPACITY,
          GENERATED_INSTRUCTION_FOLDER_CAPACITY,
        ),
        maxDocumentBearingChildDirectories:
          declared?.maxDocumentBearingChildDirectories ?? policy.maxDocumentBearingChildDirectories,
      },
    ],
  };
}
