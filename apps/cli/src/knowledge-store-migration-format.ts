// Text output of `lervo knowledge store`: plans, apply and verify receipts, restores, and exchange.
import type { KnowledgeStoreMigrationSource } from "@lervo/repository-knowledge";
import type {
  KnowledgeStoreBackupCheck,
  KnowledgeStoreMigrationApplyResult,
  KnowledgeStoreMigrationPlanResult,
  KnowledgeRestoreNotCarried,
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
  const from = (source: KnowledgeStoreMigrationSource["source"]) =>
    plan.items.filter((item) => item.from.source === source).length;
  const uncommitted = from("checkout");
  const lines = [
    `Knowledge store plan ${plan.planId}${result.recorded ? " (recorded)" : ""}`,
    `  Base: ${plan.baseBranch} at ${plan.baseRevision.slice(0, 12)}${plan.baseSource === "local" ? " (this checkout's own; nothing is pushed)" : ""}`,
    ...(result.remoteOnly.length === 0
      ? []
      : [
          `  Only on the remote, not moved: ${result.remoteOnly.length} file(s), such as ${result.remoteOnly[0]}`,
        ]),
    `  Items: ${plan.items.length}${[...counts]
      .sort()
      .map(([kind, count]) => ` · ${kind} ${count}`)
      .join("")}`,
    `  From open publication pull requests: ${from("publication_pull_request")} item(s) in ${plan.publicationPullRequests.map((pull) => `#${pull.number}`).join(", ") || "none"}`,
    ...(uncommitted === 0
      ? []
      : [`  Records Lervo wrote here that no commit holds: ${uncommitted} item(s)`]),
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

/**
 * ADR-0708: the backup check names every file that is not whole and every moved rule whose text or
 * state differs from what the move brought, with the command that restores its state.
 */
export function formatKnowledgeStoreBackupCheck(check: KnowledgeStoreBackupCheck): string {
  const broken = check.files.filter((file) => file.state !== "ok");
  const differing = check.rules.filter(
    (rule) => rule.text !== "unchanged" || rule.state !== "active",
  );
  return (
    [
      `Knowledge store plan ${check.planId} backup: ${check.directory}`,
      check.manifestPresent
        ? `  ${check.files.length - broken.length} of ${check.files.length} file(s) whole`
        : "  FAILED: the backup has no readable manifest",
      ...broken.map((file) => `  FAILED ${file.state}: ${file.path}`),
      `  ${check.rules.length - differing.length} of ${check.rules.length} moved owner rule(s) unchanged and active`,
      ...differing.map((rule) =>
        rule.text === "removed"
          ? `  removed from the store: ${rule.ruleId} (backed up at files/${rule.path})`
          : [
              `  ${rule.ruleId}: text ${rule.text}, state ${rule.state ?? "none"}`,
              ...(rule.state !== "active" ? [`lervo knowledge rules restore ${rule.ruleId}`] : []),
              ...(rule.text === "changed"
                ? [
                    `backed up at files/${rule.path}; lervo knowledge rules restore ${rule.ruleId} --text-from-backup ${check.planId}`,
                  ]
                : []),
            ].join("\n    "),
      ),
    ].join("\n") + "\n"
  );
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

/** Where the cleanup is: a pull request, or for a local plan Lervo's own commit on the base. */
function cleanupLine(result: KnowledgeStoreMigrationApplyResult): string {
  if (result.cleanupPullRequest !== null)
    return `  Cleanup pull request: #${result.cleanupPullRequest.number} ${result.cleanupPullRequest.url}`;
  return result.cleanupCommit === null
    ? "  Cleanup: not committed; a verification check failed"
    : `  Cleanup commit: ${result.cleanupCommit.slice(0, 12)} (local; nothing pushed)`;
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
      cleanupLine(result),
      ...(result.linkProposals.length === 0
        ? []
        : [
            `  Links to moved files in ${result.linkProposals.length} document(s) you own wait in a proposal: ${result.linkProposals.join(", ")} (\`lervo knowledge proposal list\`)`,
          ]),
      "  Verification:",
      formatKnowledgeStoreVerification(result.verification),
      `  Undo: lervo knowledge store restore --plan ${result.planId}`,
    ].join("\n") + "\n"
  );
}

/** Counts by kind and reason: a store can hold hundreds of proposals no repository file holds. */
function notCarriedLines(items: readonly KnowledgeRestoreNotCarried[]): string[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    const key = `${item.kind} (${item.reason})`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts.size === 0
    ? []
    : [
        `  Not written back; the store keeps them in its history: ${[...counts]
          .sort()
          .map(([key, count]) => `${count} ${key}`)
          .join(", ")}`,
        ...(items.some((item) => item.reason === "in_publication_pull_request")
          ? [
              "  Removed in the store, but their publication pull request still holds them: merging it after restore reopens it brings them back.",
            ]
          : []),
      ];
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
        ...(result.returnedPolicy
          ? [
              "  Set knowledge.authority back to repository in .lervo/knowledge/policy.yaml; commit that file so other checkouts read the repository too",
            ]
          : []),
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
        ...(result.notReopenedPublicationFiles.length === 0
          ? []
          : [
              `  Files only those pull requests held, not written to the checkout: ${list(result.notReopenedPublicationFiles)}`,
            ]),
        ...notCarriedLines(result.notCarriedItems),
      ].join("\n") + "\n"
    );
  const carried = [
    ...(result.carriedRuleIds.length === 0
      ? []
      : [
          `It writes back owner rules whose text or lifecycle the store changed since the move: ${list(result.carriedRuleIds)}.`,
        ]),
    ...(result.carriedSkills.length === 0
      ? []
      : [
          `It writes back learned skills the store changed since the move: ${list(result.carriedSkills)}.`,
        ]),
    ...notCarriedLines(result.notCarriedItems),
  ]
    .map((line) => `\n${line}`)
    .join("");
  if (result.state === "restore_declined")
    return `Not restored: follow-up #${result.pullRequest.number} of ${result.planId} was closed without merging: ${result.pullRequest.url}${carried}\nThe base branch still lacks what the Lervo store holds, and the store authority stays store. Reopen the pull request, or change the store until the base branch matches it, then run lervo knowledge store restore --plan ${result.planId} again.\n`;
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
