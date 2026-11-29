// The layout capacity of the folder Lervo writes owner rules into (ADR-0684, amending ADR-0620).
// The folder's bound is the generator contract, not the ordinary authored-directory default:
// - its output count is bounded by what context delivers (`MAXIMUM_GENERATED_INSTRUCTIONS`),
// - it holds rule files only, at depth zero,
// - a rule that replaces an older one in its scope deletes the older file.
// No policy can widen it past what context delivers: a 65th rule file would stop delivery of every
// rule. A repository override for the folder can only narrow it.
import { GENERATED_INSTRUCTION_DIRECTORY, MAXIMUM_GENERATED_INSTRUCTIONS } from "@lervo/context";
import type { RepositoryDocumentCapacityPolicy } from "@lervo/project";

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
          declared?.maxDirectDocuments ?? MAXIMUM_GENERATED_INSTRUCTIONS,
          MAXIMUM_GENERATED_INSTRUCTIONS,
        ),
        maxDocumentBearingChildDirectories:
          declared?.maxDocumentBearingChildDirectories ?? policy.maxDocumentBearingChildDirectories,
      },
    ],
  };
}
