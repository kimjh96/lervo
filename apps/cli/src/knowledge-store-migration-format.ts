// Text output of `lervo knowledge store`: plans, apply and verify receipts, restores, and exchange.
import type {
  KnowledgeStoreMigrationApplyResult,
  KnowledgeStoreMigrationPlanResult,
  KnowledgeStoreMigrationRestoreResult,
  KnowledgeStoreMigrationVerifyResult,
  KnowledgeStoreImportResult,
} from "@lervo/repository-knowledge-runtime";

export function formatKnowledgeStoreMigrationPlan(
  result: KnowledgeStoreMigrationPlanResult,
): string {
  const { plan } = result;
  const counts = new Map<string, number>();
  for (const item of plan.items) counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
  const fromPulls = plan.items.filter((item) => item.from.source !== "base_tree").length;
  const lines = [
    `Knowledge store plan ${plan.planId}${result.recorded ? " (recorded)" : ""}`,
    `  Base: ${plan.baseBranch} at ${plan.baseRevision.slice(0, 12)}`,
    `  Items: ${plan.items.length}${[...counts]
      .sort()
      .map(([kind, count]) => ` · ${kind} ${count}`)
      .join("")}`,
    `  From open publication pull requests: ${fromPulls} item(s) in ${plan.publicationPullRequests.map((pull) => `#${pull.number}`).join(", ") || "none"}`,
    `  Inbound links to rewrite: ${plan.inboundLinks.length} in ${new Set(plan.inboundLinks.map((link) => link.document)).size} document(s)`,
    `  Owner-rule candidates left queued for the store: ${plan.pendingCandidateIds.length}`,
  ];
  if (result.blockers.length > 0)
    lines.push(
      `  Blocked (${result.blockers.length}); nothing applies until each is resolved:`,
      ...result.blockers.map((blocker) => `    ${blocker.code}: ${blocker.path}`),
    );
  else lines.push(`  Apply: lervo knowledge store apply --plan ${plan.planId}`);
  return `${lines.join("\n")}\n`;
}

export function formatKnowledgeStoreVerification(
  result: KnowledgeStoreMigrationVerifyResult,
): string {
  return [
    ...result.checks.map(
      (check) => `  ${check.result === "passed" ? "passed" : "FAILED"} ${check.checkId}`,
    ),
    ...result.pendingChecks.map(
      (checkId) =>
        `  pending ${checkId} (record it with --check ${checkId}=passed|failed once measured)`,
    ),
    ...result.mismatchedItemIds.slice(0, 20).map((itemId) => `  store bytes differ: ${itemId}`),
    ...result.unresolvedLinks
      .slice(0, 20)
      .map((link) => `  unresolved link: ${link.document} -> ${link.target}`),
  ].join("\n");
}

export function formatKnowledgeStoreApply(result: KnowledgeStoreMigrationApplyResult): string {
  return (
    [
      `Knowledge store plan ${result.planId} ${result.imported ? "applied" : "was already applied; finished its remaining steps"} · store v${result.storeVersion}`,
      `  Closed publication pull requests: ${result.closedPublicationPullRequests.map((number) => `#${number}`).join(", ") || "none"}`,
      ...(result.publicationPullRequestsLeftOpen.length === 0
        ? []
        : [
            `  Left open, their head moved since the plan: ${result.publicationPullRequestsLeftOpen.map((number) => `#${number}`).join(", ")}`,
          ]),
      `  Cleanup pull request: #${result.cleanupPullRequest.number} ${result.cleanupPullRequest.url}`,
      "  Verification:",
      formatKnowledgeStoreVerification(result.verification),
      `  Undo: lervo knowledge store restore --plan ${result.planId}`,
    ].join("\n") + "\n"
  );
}

export function formatKnowledgeStoreRestore(result: KnowledgeStoreMigrationRestoreResult): string {
  const list = (numbers: readonly (number | string)[]) => numbers.join(", ");
  if (result.state === "restored")
    return (
      [
        `Restored plan ${result.planId}: this repository's knowledge is read from the repository again.`,
        ...(result.restoredFiles.length === 0
          ? []
          : [`  Put back in the checkout, where missing: ${result.restoredFiles.length} file(s)`]),
        ...(result.keptFiles.length === 0
          ? []
          : [`  Kept as the checkout holds them (other bytes): ${list(result.keptFiles)}`]),
        ...(result.reopenedPublicationPullRequests.length === 0
          ? []
          : [
              `  Reopened publication pull requests: ${list(result.reopenedPublicationPullRequests.map((n) => `#${n}`))}`,
            ]),
        ...(result.notReopenedPublicationPullRequests.length === 0
          ? []
          : [
              `  Could not reopen: ${list(result.notReopenedPublicationPullRequests.map((n) => `#${n}`))}; their items are in the store's history`,
            ]),
      ].join("\n") + "\n"
    );
  const carried =
    result.carriedRuleIds.length === 0
      ? ""
      : `\nIt writes back owner rules the store changed since the move: ${list(result.carriedRuleIds)}.`;
  return result.state === "restore_opened"
    ? `Opened #${result.pullRequest.number} to restore ${result.planId}: ${result.pullRequest.url}${carried}\nThe store authority stays store until it merges; then run lervo knowledge store restore --plan ${result.planId} again.\n`
    : `The restore pull request #${result.pullRequest.number} of ${result.planId} has not merged yet: ${result.pullRequest.url}${carried}\n`;
}

export function formatKnowledgeStoreImport(result: KnowledgeStoreImportResult): string {
  const lines = [
    `Imported bundle ${result.bundleDigest} · store v${result.storeVersion} · ${result.resolvedItemIds.length} item(s) taken · ${result.migrationRecords} migration record(s)`,
  ];
  if (result.conflictItemIds.length > 0)
    lines.push(
      `  ${result.conflictItemIds.length} owner rule(s) differed on both hosts; the imported text is in effect, and the earlier text stays in the store's history:`,
      ...result.conflictItemIds.map((itemId) => `    ${itemId}`),
    );
  return `${lines.join("\n")}\n`;
}
