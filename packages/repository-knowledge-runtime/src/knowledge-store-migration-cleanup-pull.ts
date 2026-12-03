// The cleanup pull request opened at apply (migration.md "Cleanup pull request"), and closing the
// publication pull requests whose items apply imported. The cleanup deletes the moved files, sets
// `knowledge.authority: store`, writes the Prettier frozen list, and rewrites inbound links. A link
// inside user-owned content changes only here, in a reviewed pull request (invariant 5).
import { loadDocumentManifests } from "@lervo/project";
import {
  knowledgeFormatFrozenPaths,
  rewriteKnowledgeLinks,
  sha256,
  withKnowledgeFrozenList,
  type KnowledgeFrozenListEntry,
  withPolicyKnowledgeAuthority,
  type KnowledgeLinkTarget,
  type KnowledgeStoreMigrationPlan,
} from "@lervo/repository-knowledge";

import type {
  KnowledgeStoreMigrationForge,
  KnowledgeStoreMigrationPullRequest,
} from "./knowledge-store-migration-forge.js";
import {
  KnowledgeStoreMigrationGitError,
  pushCleanupBranch,
  readBlobs,
  treeEntries,
  type KnowledgeCleanupChanges,
} from "./knowledge-store-migration-git.js";

const POLICY = ".lervo/knowledge/policy.yaml";
const PRETTIER_IGNORE = ".prettierignore";
const NORMALIZATIONS = ".lervo/knowledge/document-normalizations";

/** The cleanup branch of a plan's cycle; a reapply after a restore opens its own. */
export function knowledgeCleanupBranch(planId: string, cycle: number): string {
  return `lervo/knowledge-store-cleanup-${planId}${cycle === 0 ? "" : `-r${cycle}`}`;
}

export function knowledgeRestoreBranch(planId: string, cycle: number): string {
  return `lervo/knowledge-store-restore-${planId}${cycle === 0 ? "" : `-r${cycle}`}`;
}

export function decode(bytes: Uint8Array | undefined): string {
  return bytes === undefined ? "" : new TextDecoder("utf8").decode(bytes);
}

/** Every path the plan moves, with the item each names, for the removal and the link rewrite. */
export function movedTargets(plan: KnowledgeStoreMigrationPlan): Map<string, KnowledgeLinkTarget> {
  const targets = new Map<string, KnowledgeLinkTarget>();
  for (const item of plan.items) {
    const target = { itemId: item.itemId, kind: item.kind, title: item.title };
    targets.set(item.path, target);
    for (const companion of item.companions) targets.set(companion, target);
  }
  return targets;
}

/** The cleanup commit's changes, read from the plan's base revision. */
/**
 * Each frozen path with the hash of the bytes the cleanup leaves it: its rewritten text, or its
 * bytes at the base. The cleanup is the list's snapshot, so its own link rewrites are what stays
 * frozen. A path the base tree lacks is not listed, because it would fail the check as stale.
 */
async function frozenListEntries(
  repositoryRoot: string,
  baseRevision: string,
  frozen: readonly string[],
  written: ReadonlyMap<string, string>,
): Promise<KnowledgeFrozenListEntry[]> {
  const entries =
    frozen.length === 0 ? [] : await treeEntries(repositoryRoot, baseRevision, frozen);
  const blobs = await readBlobs(
    repositoryRoot,
    entries.map((entry) => entry.blob),
  );
  const onBase = new Map(entries.map((entry) => [entry.path, blobs.get(entry.blob)!]));
  return frozen.flatMap((path) => {
    const rewritten = written.get(path);
    const bytes = rewritten === undefined ? onBase.get(path) : Buffer.from(rewritten);
    return bytes === undefined ? [] : [{ path, contentHash: sha256(bytes) }];
  });
}

/**
 * `revision` is the commit the changes apply to: the plan's base for a pull request, the checkout's
 * `HEAD` for a local commit. `rewriteLinks: false` leaves every document as it is, for a commit no
 * person reviews: links in user-owned documents then change only through a proposal (invariant 5).
 */
export async function knowledgeCleanupChanges(
  repositoryRoot: string,
  plan: KnowledgeStoreMigrationPlan,
  options: { revision?: string; rewriteLinks?: boolean } = {},
): Promise<KnowledgeCleanupChanges & { frozenPathCount: number }> {
  const revision = options.revision ?? plan.baseRevision;
  const targets = movedTargets(plan);
  const documents =
    options.rewriteLinks === false
      ? []
      : [...new Set(plan.inboundLinks.map((link) => link.document))];
  const entries = await treeEntries(repositoryRoot, revision, [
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
  for (const document of documents) {
    if (removed.has(document)) continue;
    const before = decode(read(document));
    const after = rewriteKnowledgeLinks(document, before, targets);
    if (after !== before) write.set(document, after);
  }
  const listed = await frozenListEntries(repositoryRoot, revision, frozen, write);
  write.set(PRETTIER_IGNORE, withKnowledgeFrozenList(decode(read(PRETTIER_IGNORE)), listed));
  return { remove, write, frozenPathCount: listed.length };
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
    "## Merging",
    "",
    "Merge this pull request with a merge commit, not a squash. The frozen-list check skips its changed-path rule only for the change that writes the list. A merge commit puts this pull request into the merge base of any branch stacked on it, so that branch is checked normally; after a squash, the branch would still read as writing the list and skip the rule. Restore also reverts the merge commit.",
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
  cycle: number;
  forge: KnowledgeStoreMigrationForge;
}): Promise<KnowledgeStoreMigrationPullRequest> {
  const branch = knowledgeCleanupBranch(input.plan.planId, input.cycle);
  const existing = await input.forge.pullRequest(branch);
  if (existing !== null && existing.state !== "closed") return existing;
  const changes = await knowledgeCleanupChanges(input.repositoryRoot, input.plan);
  const pushed = await pushCleanupBranch({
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
  if (pushed.commit === null) throw new KnowledgeStoreMigrationGitError("commit");
  return input.forge.createPullRequest({
    headBranch: branch,
    baseBranch: input.plan.baseBranch,
    title: "chore: move Lervo knowledge to the Lervo store",
    body: cleanupBody(input.plan, changes.frozenPathCount),
  });
}

/**
 * Closes each publication pull request the plan imported, naming the plan, but only while its head
 * is still the commit the plan read: a later commit, such as one another host pushed to the
 * publication branch, was never imported and stays open.
 */
export async function closeImportedPublicationPullRequests(input: {
  plan: KnowledgeStoreMigrationPlan;
  forge: KnowledgeStoreMigrationForge;
  open: readonly KnowledgeStoreMigrationPullRequest[];
}): Promise<{ closed: number[]; leftOpen: number[] }> {
  const closed: number[] = [];
  const leftOpen: number[] = [];
  for (const pull of input.plan.publicationPullRequests) {
    const current = input.open.find((candidate) => candidate.number === pull.number);
    if (current === undefined) continue;
    if (current.headRevision !== pull.headRevision) {
      leftOpen.push(pull.number);
      continue;
    }
    await input.forge.closePullRequest(
      pull.number,
      `Lervo knowledge store plan ${input.plan.planId} imported this pull request's items at ${pull.headRevision} into the Lervo store, which now holds this repository's knowledge (ADR-0687). Restoring the plan reopens it.`,
    );
    closed.push(pull.number);
  }
  return { closed, leftOpen };
}

/**
 * Reopens each publication pull request the plan closed, while its head is still the one it
 * imported, so its items return to the repository's own flow. One GitHub cannot reopen, such as
 * one whose branch moved or was deleted, is reported instead.
 */
export async function reopenImportedPublicationPullRequests(input: {
  plan: KnowledgeStoreMigrationPlan;
  forge: KnowledgeStoreMigrationForge;
}): Promise<{ reopened: number[]; notReopened: number[] }> {
  const reopened: number[] = [];
  const notReopened: number[] = [];
  for (const pull of input.plan.publicationPullRequests) {
    const current = await input.forge.pullRequestByNumber(pull.number);
    if (current === null || current.state === "open" || current.state === "merged") continue;
    try {
      if (current.headRevision !== pull.headRevision) throw new Error("head moved");
      await input.forge.reopenPullRequest(
        pull.number,
        `Lervo restored this repository's knowledge to the repository (plan ${input.plan.planId}); this pull request carries its items again.`,
      );
      reopened.push(pull.number);
    } catch {
      notReopened.push(pull.number);
    }
  }
  return { reopened, notReopened };
}
