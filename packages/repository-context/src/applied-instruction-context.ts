import {
  ContextPreparationError,
  type PackedInstructionSection,
  generatedInstructionPaths,
  instructionSourceFromBytes,
  storeOwnerRulePath,
  normalizeRepositoryPath,
  packInstructionSources,
  readInstructionSource,
  resolveInstructionPrecedence,
  type InstructionTargets,
} from "@lervo/context";
import { canonicalHash } from "@lervo/search";
import {
  MAXIMUM_INSTRUCTION_CATALOG_ENTRIES,
  type InstructionPreparationReport,
} from "@lervo/schemas";

/** One owner rule as the Lervo store holds it. */
export interface StoreOwnerRule {
  ruleId: string;
  bytes: Uint8Array;
}

/**
 * The owner rules the Lervo store delivers under store authority, or null while the repository
 * holds them in its rule folder. It throws when it cannot tell, so nothing passes as complete with
 * no rule (rule_71ba2fb3). The caller reads the store; this package cannot depend on its reader.
 */
export type StoreOwnerRules = () => Promise<readonly StoreOwnerRule[] | null>;

/** The store's rules as instruction sources, named so no text points at the removed folder. */
export function storeOwnerRuleSources(
  rules: readonly StoreOwnerRule[],
  expectedPaths: readonly string[] | null,
  targets?: InstructionTargets,
) {
  if (rules.length > MAXIMUM_INSTRUCTION_CATALOG_ENTRIES)
    throw new ContextPreparationError(
      "instruction_catalog_overflow",
      "Instruction catalog exceeds its supported capacity.",
    );
  return rules.map((rule) =>
    instructionSourceFromBytes(storeOwnerRulePath(rule.ruleId), rule.bytes, expectedPaths, targets),
  );
}

/**
 * ADR-0719: the byte room that holds applicable owner rules in full, leaving room for evidence under
 * the 1 MiB preparation bound. Rules past it are not dropped silently: the packer reports each one
 * as omitted with `instruction_capacity_insufficient` (ADR-0819).
 */
export const APPLIED_OWNER_RULES_MAXIMUM_BYTES = 512 * 1024;

/** Fresh bounded owner-rule reads; no full repository scan, model, or task-text authority inference. */
export async function prepareAppliedInstructionContext(input: {
  repositoryRoot: string;
  expectedPaths: readonly string[] | null;
  maximumBytes: number;
  targets?: InstructionTargets;
  /** Under store authority, the rules the store delivers; the rule folder otherwise. */
  storeRules?: StoreOwnerRules;
}): Promise<{
  context: string;
  report: InstructionPreparationReport;
  preparedPaths: string[];
  sections: PackedInstructionSection[];
}> {
  const targets =
    input.expectedPaths === null || input.expectedPaths.length === 0
      ? null
      : [...new Set(input.expectedPaths.map(normalizeRepositoryPath))].sort();
  const targetDigest = canonicalHash({ paths: targets, ...input.targets });
  try {
    const stored = (await input.storeRules?.()) ?? null;
    if (stored !== null)
      return packInstructionSources({
        sources: resolveInstructionPrecedence(
          storeOwnerRuleSources(stored, targets, input.targets),
        ),
        targetDigest,
        maximumBytes: input.maximumBytes,
      });
    const paths = await generatedInstructionPaths(input.repositoryRoot);
    // Reads run together; each prompt prepares these, and one at a time they added up.
    const sources = await Promise.all(
      paths.map((path) =>
        readInstructionSource(input.repositoryRoot, path, targets, input.targets),
      ),
    );
    const result = packInstructionSources({
      sources: resolveInstructionPrecedence(sources),
      targetDigest,
      maximumBytes: input.maximumBytes,
    });
    // Bind both membership and exact bytes again before exposing the prepared clauses.
    if (
      canonicalHash(await generatedInstructionPaths(input.repositoryRoot)) !== canonicalHash(paths)
    )
      throw new ContextPreparationError(
        "document_changed_during_read",
        "Instruction membership changed.",
      );
    const current = await Promise.all(
      sources.map((source) =>
        readInstructionSource(input.repositoryRoot, source.path, targets, input.targets),
      ),
    );
    if (current.some((reread, index) => reread.contentHash !== sources[index]!.contentHash))
      throw new ContextPreparationError(
        "document_changed_during_read",
        "Instruction source changed.",
      );
    return result;
  } catch (error) {
    return {
      context: "",
      preparedPaths: [],
      sections: [],
      report: {
        schemaVersion: 1,
        scope: "applied_owner_rules",
        status: "unavailable",
        catalogDigest: null,
        targetDigest,
        observedCount: null,
        applicableCount: null,
        excludedCount: null,
        unresolvedCount: null,
        preparedCount: 0,
        omittedCount: null,
        preparedByteCount: 0,
        reasonCodes: [
          error instanceof ContextPreparationError
            ? error.code === "document_changed_during_read"
              ? "instruction_source_changed"
              : error.code === "instruction_catalog_overflow"
                ? "instruction_catalog_overflow"
                : error.code === "required_rule_unresolved" ||
                    error.code === "invalid_expected_path"
                  ? "instruction_scope_invalid"
                  : error.code === "unsafe_document_path"
                    ? "instruction_source_unsafe"
                    : "instruction_source_unavailable"
            : "instruction_source_unavailable",
        ],
        delivery: "unobserved",
      },
    };
  }
}
