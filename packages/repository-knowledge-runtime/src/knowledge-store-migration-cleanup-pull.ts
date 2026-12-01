// The cleanup pull request opened at apply (migration.md "Cleanup pull request"), and closing the
// publication pull requests whose items apply imported. The cleanup deletes the moved files, sets
// `knowledge.authority: store`, writes the Prettier frozen list, and rewrites inbound links. A link
// inside user-owned content changes only here, in a reviewed pull request (invariant 5).
import { loadDocumentManifests } from "@lervo/project";
import {
  knowledgeFormatFrozenPaths,
  rewriteKnowledgeLinks,
  withKnowledgeFrozenList,
  withPolicyKnowledgeAuthority,
  type KnowledgeLinkTarget,
  type KnowledgeStoreMigrationPlan,
} from "@lervo/repository-knowledge";

import type {
  KnowledgeStoreMigrationForge,
  KnowledgeStoreMigrationPullRequest,
} from "./knowledge-store-migration-forge.js";
import {
  pushCleanupBranch,
  readBlobs,
  treeEntries,
  type KnowledgeCleanupChanges,
} from "./knowledge-store-migration-git.js";

const POLICY = ".lervo/knowledge/policy.yaml";
const PRETTIER_IGNORE = ".prettierignore";
const NORMALIZATIONS = ".lervo/knowledge/document-normalizations";

export function knowledgeCleanupBranch(planId: string): string {
  return `lervo/knowledge-store-cleanup-${planId}`;
}

export function knowledgeRestoreBranch(planId: string): string {
  return `lervo/knowledge-store-restore-${planId}`;
}

function decode(bytes: Uint8Array | undefined): string {
  return bytes === undefined ? "" : new TextDecoder("utf8").decode(bytes);
}

/** Every path the plan moves, with the item each names, for the removal and the link rewrite. */
function movedTargets(plan: KnowledgeStoreMigrationPlan): Map<string, KnowledgeLinkTarget> {
  const targets = new Map<string, KnowledgeLinkTarget>();
  for (const item of plan.items) {
    const target = { itemId: item.itemId, kind: item.kind, title: item.title };
    targets.set(item.path, target);
    for (const companion of item.companions) targets.set(companion, target);
  }
  return targets;
}

/** The cleanup commit's changes, read from the plan's base revision. */
export async function knowledgeCleanupChanges(
  repositoryRoot: string,
  plan: KnowledgeStoreMigrationPlan,
): Promise<KnowledgeCleanupChanges & { frozenPathCount: number }> {
  const targets = movedTargets(plan);
  const documents = [...new Set(plan.inboundLinks.map((link) => link.document))];
  const entries = await treeEntries(repositoryRoot, plan.baseRevision, [
    ...new Set([...targets.keys(), POLICY, PRETTIER_IGNORE, NORMALIZATIONS, ...documents]),
  ]);
  const onBase = new Map(entries.map((entry) => [entry.path, entry]));
  const blobs = await readBlobs(
    repositoryRoot,
    entries
      .filter((entry) => !targets.has(entry.path) || entry.path.startsWith(NORMALIZATIONS))
      .map((entry) => entry.blob),
  );
  const read = (path: string) => {
    const entry = onBase.get(path);
    return entry === undefined ? undefined : blobs.get(entry.blob);
  };
  const remove = [...targets.keys()].filter((path) => onBase.has(path)).sort();
  const removed = new Set(remove);
  // The ownership registry is untracked in some repositories, so this host's copy is read.
  const documentRecords = (await loadDocumentManifests(repositoryRoot).catch(() => [])).map(
    (manifest) => manifest.record,
  );
  const frozen = knowledgeFormatFrozenPaths({
    documentRecords,
    normalizationRecords: entries
      .filter(
        (entry) => entry.path.startsWith(`${NORMALIZATIONS}/`) && entry.path.endsWith(".yaml"),
      )
      .map((entry) => decode(blobs.get(entry.blob))),
  }).filter((path) => !removed.has(path));
  const write = new Map<string, string>();
  write.set(POLICY, withPolicyKnowledgeAuthority(decode(read(POLICY)), "store"));
  write.set(PRETTIER_IGNORE, withKnowledgeFrozenList(decode(read(PRETTIER_IGNORE)), frozen));
  for (const document of documents) {
    if (removed.has(document)) continue;
    const before = decode(read(document));
    const after = rewriteKnowledgeLinks(document, before, targets);
    if (after !== before) write.set(document, after);
  }
  return { remove, write, frozenPathCount: frozen.length };
}

function cleanupBody(plan: KnowledgeStoreMigrationPlan, frozenPathCount: number): string {
  const counts = new Map<string, number>();
  for (const item of plan.items) counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
  return [
    "## Summary",
    "",
    `Lervo moved this repository's knowledge to the Lervo store under plan \`${plan.planId}\` (ADR-0687). This pull request removes the moved files from the repository.`,
    "",
    ...[...counts].sort().map(([kind, count]) => `- ${kind}: ${count}`),
    "",
    `It sets \`knowledge.authority: store\` in \`${POLICY}\` for CI and fresh clones, lists ${frozenPathCount} paths Prettier skips today in a Lervo-managed block of \`${PRETTIER_IGNORE}\`, and rewrites ${plan.inboundLinks.length} inbound links as \`lervo:<kind>/<item-id>\`.`,
    "",
    "## Undo",
    "",
    `\`lervo knowledge store restore --plan ${plan.planId}\` closes this pull request, or after it merges opens one that reverts it.`,
  ].join("\n");
}

/**
 * Opens the cleanup pull request, or returns the one already open for this plan. The branch is
 * built from the plan's base revision in a temporary worktree.
 */
export async function openKnowledgeCleanupPullRequest(input: {
  repositoryRoot: string;
  remote: string;
  plan: KnowledgeStoreMigrationPlan;
  forge: KnowledgeStoreMigrationForge;
}): Promise<KnowledgeStoreMigrationPullRequest> {
  const branch = knowledgeCleanupBranch(input.plan.planId);
  const existing = await input.forge.pullRequest(branch);
  if (existing !== null && existing.state !== "closed") return existing;
  const changes = await knowledgeCleanupChanges(input.repositoryRoot, input.plan);
  await pushCleanupBranch({
    repositoryRoot: input.repositoryRoot,
    remote: input.remote,
    baseRevision: input.plan.baseRevision,
    branch,
    message: [
      "chore: move Lervo knowledge to the Lervo store",
      "",
      `Removes the files that plan ${input.plan.planId} moved to the Lervo store,`,
      "sets the store authority for readers without a store, and freezes the paths",
      "Prettier skips today.",
    ].join("\n"),
    changes,
  });
  return input.forge.createPullRequest({
    headBranch: branch,
    baseBranch: input.plan.baseBranch,
    title: "chore: move Lervo knowledge to the Lervo store",
    body: cleanupBody(input.plan, changes.frozenPathCount),
  });
}

/** Closes each open publication pull request the plan imported, naming the plan. */
export async function closeImportedPublicationPullRequests(input: {
  plan: KnowledgeStoreMigrationPlan;
  forge: KnowledgeStoreMigrationForge;
  openNumbers: ReadonlySet<number>;
}): Promise<number[]> {
  const closed: number[] = [];
  for (const pull of input.plan.publicationPullRequests) {
    if (!input.openNumbers.has(pull.number)) continue;
    await input.forge.closePullRequest(
      pull.number,
      `Lervo knowledge store plan ${input.plan.planId} imported this pull request's items into the Lervo store, which now holds this repository's knowledge (ADR-0687).`,
    );
    closed.push(pull.number);
  }
  return closed;
}
