import { assertCompleteRepositoryKnowledgeScan } from "./scan-coverage.js";
import { createHash } from "node:crypto";

import { createKnowledgeInstructionBootstrapPlan } from "./instruction-bootstrap.js";
import { planInstructionBridgeAfterMigration } from "./instruction-bridge.js";
import { MAINTAINED_INSTRUCTION_BRIDGE } from "./instruction-bridge-record.js";
import { scanCompleteConfiguredRepositoryKnowledge } from "./compiler.js";
import {
  snapshotConfiguredKeepingFiles,
  type KeptRepositoryReadings,
} from "./configured-scan-kept-files.js";
import { createRepositoryLayoutMigrationPlan } from "./repository-layout-migration.js";
import { withKeptGitHistory } from "./lint-git-history.js";
import { lintRepositoryKnowledge } from "./lint-query.js";
import { recordDocumentLifecycle } from "./document-lifecycle-observation.js";
import { inspectConfiguredDocumentNormalization } from "./document-normalization.js";
import { assertNoKnowledgeMaterializationTransaction } from "./materialization-owner.js";
import {
  canonicalizationCandidateHeld,
  listCanonicalizationCandidates,
} from "./canonicalization-candidate-record.js";
import type { DocumentNormalizationLifecycleInspection } from "./document-normalization.js";
import { withProcessCostScope } from "./process-cost-observation.js";
import type { DocumentDerivations } from "./document-derivations.js";
import { inspectStructuralKnowledge } from "./structural-currency.js";
import type {
  KnowledgeLintResult,
  RepositoryKnowledgeScan,
  RepositorySourceUnitIdentity,
} from "./types.js";

export type RepositoryKnowledgeCurrencyReason =
  | "instruction_bootstrap_pending"
  | "layout_migration_pending"
  | "knowledge_migration_pending"
  | "instruction_bridge_pending"
  | "normalization_pending"
  | "knowledge_lint_invalid"
  | "canonicalization_pending"
  | "knowledge_snapshot_changed";

/**
 * What the caller has just read of the repository: a scan alone, or one with what the plans and the
 * lint ask of its unchanged documents. With the second, an inspection after an edit follows what
 * changed, and what it reads anew is kept for the next one (ADR-1188).
 */
type PreparedCurrencyReadings =
  | { preparedScan?: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>; keptReadings?: never }
  | { keptReadings: KeptRepositoryReadings; preparedScan?: never };

/**
 * Read-only: whether managed knowledge is current, and the snapshot it was checked against. It
 * never applies a migration, so a background owner cannot rewrite a user's working tree.
 */
export async function inspectRepositoryKnowledgeCurrency(
  repositoryRoot: string,
  options: PreparedCurrencyReadings & {
    /** The normalization inspection of the same prepared scan, for a caller that already has it. */
    preparedNormalization?: DocumentNormalizationLifecycleInspection;
    /** What earlier inspections of this repository derived from each document. */
    derivations?: DocumentDerivations;
  } = {},
): Promise<{
  current: boolean;
  snapshotHash: string;
  reasons: RepositoryKnowledgeCurrencyReason[];
}> {
  await assertNoKnowledgeMaterializationTransaction({ repositoryRoot });
  // A caller-prepared scan saves one repository walk; the closing rescan still fences it.
  const { derivations, keptReadings } = options;
  const scan =
    keptReadings?.scan ??
    options.preparedScan ??
    (await scanCompleteConfiguredRepositoryKnowledge(repositoryRoot)).scan;
  assertCompleteRepositoryKnowledgeScan(repositoryRoot, scan);
  const shared = { preparedScan: scan };
  // A scan alone holds every text, so its plans need no kept facts.
  const planned = {
    ...shared,
    documentFacts: keptReadings?.documentFacts,
    preparedConcepts: keptReadings?.preparedConcepts,
  };
  const generations = keptReadings?.generations;
  const [bootstrap, layout, structural, normalization] = await Promise.all([
    withProcessCostScope("bootstrap", () =>
      createKnowledgeInstructionBootstrapPlan({ repositoryRoot, ...shared }),
    ),
    withProcessCostScope("layout", () =>
      createRepositoryLayoutMigrationPlan({
        repositoryRoot,
        derivations,
        generatedPaths: generations?.paths,
        ...planned,
      }),
    ),
    withProcessCostScope("migration", () =>
      inspectStructuralKnowledge({ repositoryRoot, derivations, generations, ...planned }),
    ),
    options.preparedNormalization ??
      inspectConfiguredDocumentNormalization({
        repositoryRoot,
        ...shared,
        ...(keptReadings === undefined ? {} : { documentFacts: keptReadings.documentFacts }),
      }),
  ]);
  // ADR-0872: with no canonical entrypoint yet, the bridge stays pending behind the migration.
  const bridge = await withProcessCostScope("bridge", () =>
    planInstructionBridgeAfterMigration(
      { operations: structural.createdEntrypoints.map((path) => ({ path, action: "create" })) },
      { repositoryRoot, provider: MAINTAINED_INSTRUCTION_BRIDGE, derivations, ...planned },
    ),
  );
  const lint = await withProcessCostScope("lint", () =>
    lintInspectedKnowledge(repositoryRoot, scan, {
      preparedNormalization: normalization,
      derivations,
      keptReadings,
    }),
  );
  const reasons: RepositoryKnowledgeCurrencyReason[] = [];
  if (bootstrap.status !== "not_applicable") reasons.push("instruction_bootstrap_pending");
  if (layout.status !== "current") reasons.push("layout_migration_pending");
  if (!structural.current) reasons.push("knowledge_migration_pending");
  if (bridge === null || bridge.status !== "current") reasons.push("instruction_bridge_pending");
  if (normalization.pendingDocuments.length > 0) reasons.push("normalization_pending");
  if (lint.coverage !== "complete" || !lint.valid) reasons.push("knowledge_lint_invalid");
  const candidates = await listCanonicalizationCandidates(repositoryRoot);
  // ADR-0561: a candidate the reviewer deferred twice is held as Lervo debt, shown in attention
  // with its age; like a parked source, it does not keep the rest of knowledge from currency.
  if (
    candidates.some(
      (candidate) =>
        ["candidate", "pending", "stale"].includes(candidate.observedState) &&
        !(candidate.observedState === "pending" && canonicalizationCandidateHeld(candidate)),
    )
  )
    reasons.push("canonicalization_pending");
  const closing =
    keptReadings === undefined
      ? (await scanCompleteConfiguredRepositoryKnowledge(repositoryRoot)).scan
      : await withProcessCostScope("closing", () => snapshotConfiguredKeepingFiles(repositoryRoot));
  if (closing.snapshotId !== scan.snapshotId) reasons.push("knowledge_snapshot_changed");
  // ADR-0562 shadow: after the closing rescan, the lifecycle records beside the staleness reading;
  // it never decides currency, and a failure only leaves the shadow reading missing.
  await withProcessCostScope("lifecycle", () =>
    recordDocumentLifecycle({ root: repositoryRoot, now: new Date() }),
  ).catch(() => undefined);
  return {
    current: reasons.length === 0,
    snapshotHash: `sha256:${createHash("sha256").update(scan.snapshotId).digest("hex")}`,
    reasons,
  };
}

/** The lint of an inspection, which with kept readings also takes and keeps the Git histories. */
async function lintInspectedKnowledge(
  repositoryRoot: string,
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>,
  input: {
    preparedNormalization: DocumentNormalizationLifecycleInspection;
    derivations: DocumentDerivations | undefined;
    keptReadings: KeptRepositoryReadings | undefined;
  },
): Promise<KnowledgeLintResult> {
  const { preparedNormalization, derivations, keptReadings } = input;
  const options = {
    preparedScan: scan,
    preparedNormalization,
    // The background knowledge pass owns the rebuildable document staleness projection.
    documentStaleness: "evaluate_and_record",
    derivations,
  } as const;
  if (keptReadings === undefined) return lintRepositoryKnowledge(repositoryRoot, options);
  const { documentFacts, preparedConcepts } = keptReadings;
  // Whoever reads the records learns of a history that could not be stored (ADR-0838).
  const { value } = await withKeptGitHistory(repositoryRoot, (stalenessGit) =>
    lintRepositoryKnowledge(repositoryRoot, {
      ...options,
      stalenessGit,
      documentFacts,
      preparedConcepts,
      relationWeb: "refresh",
    }),
  );
  return value;
}
