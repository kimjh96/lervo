// The migration plan of one repository (ADR-0687, migration.md "Phases"): what moves, from where,
// with which bytes and Git history, and which repository documents link to it. The plan is a
// local document in the store's CAS, addressed by its digest, which `knowledge.migration.recorded`
// names; it holds paths, so it never enters an event.
import { canonicalJson, sha256 } from "./integrity.js";
import type { KnowledgeItemKind } from "./knowledge-store-ledger.js";

/**
 * Where an item's bytes come from: the base branch, an open publication pull request's head, or
 * the checkout's folder, for a record Lervo wrote there and nobody committed (ADR-0935).
 */
export type KnowledgeStoreMigrationSource =
  | { source: "base_tree" }
  | { source: "publication_pull_request"; pullRequest: number; headRevision: string }
  | { source: "checkout" };

export interface KnowledgeStoreMigrationItem {
  itemId: string;
  kind: KnowledgeItemKind;
  /** The repository path it moves from; the alias table maps it to the item. */
  path: string;
  contentHash: string;
  byteCount: number;
  /** The H1 of an owner rule or the name of a learned skill; the cleanup link rewrite shows it. */
  title: string | null;
  from: KnowledgeStoreMigrationSource;
  /** Other tracked paths that leave with the item, such as a skill's `.claude/skills` link. */
  companions: string[];
}

/** One commit of a moved file's history; the author is only an HMAC under the store's key. */
export interface KnowledgeStoreMigrationCommit {
  sha: string;
  committedAt: string;
  authorIdentityHash: string;
  identityKeyId: string;
}

export interface KnowledgeStoreMigrationInboundLink {
  /** The repository document that links to a moved item. */
  document: string;
  /** The link target exactly as the document writes it. */
  target: string;
  /** The repository path the target resolves to, which the alias table maps. */
  targetPath: string;
  itemId: string;
}

/**
 * The plan body names no store version: planning again after an interrupted import, or after a
 * restore, gives the same plan, so apply resumes it instead of refusing it as stale.
 */
export interface KnowledgeStoreMigrationPlanBody {
  schemaVersion: 1;
  projectId: string;
  repositoryId: string;
  baseBranch: string;
  /** The base branch commit the plan read. */
  baseRevision: string;
  /**
   * `local`: the checkout's own branch held commits its remote lacked, so the plan read it, and
   * apply commits the cleanup there instead of pushing a pull request (pli_b0304b57).
   */
  baseSource?: "local";
  items: KnowledgeStoreMigrationItem[];
  history: { itemId: string; commits: KnowledgeStoreMigrationCommit[] }[];
  inboundLinks: KnowledgeStoreMigrationInboundLink[];
  /** Open publication pull requests whose items the plan imports; apply closes each. */
  publicationPullRequests: { number: number; headRevision: string }[];
  /**
   * Owner-rule candidates still in this host's capture queue. They stay queued: once apply sets
   * `store`, intake writes them to the store in their current state.
   */
  pendingCandidateIds: string[];
}

export interface KnowledgeStoreMigrationPlan extends KnowledgeStoreMigrationPlanBody {
  planId: string;
}

/** Why a repository cannot be planned yet; planning reports every one instead of guessing. */
export interface KnowledgeStoreMigrationBlocker {
  code:
    | "knowledge_store_migration_root_unlisted"
    | "knowledge_store_migration_item_unidentifiable"
    | "knowledge_store_migration_item_too_large"
    | "knowledge_store_migration_item_duplicate"
    | "knowledge_store_migration_publication_unreadable"
    /**
     * A local plan only: an open publication pull request changes a file the checkout's own base
     * deleted, such as a rule the owner retired there. Importing it would bring the rule back.
     */
    | "knowledge_store_migration_publication_retired_locally"
    /**
     * The checkout holds other bytes than the plan moves: uncommitted, or on a branch the base
     * lacks. The store would not have them, so they would stop applying (ADR-0935).
     */
    | "knowledge_store_migration_checkout_differs"
    /**
     * An untracked record Lervo wrote, in a shallow clone: whether the base branch deleted it lies
     * beyond the history the clone holds, and taking it could bring it back (ADR-0935, decision 9).
     */
    | "knowledge_store_migration_history_shallow";
  path: string;
}

function byPath<T extends { path: string }>(left: T, right: T): number {
  return left.path < right.path ? -1 : left.path > right.path ? 1 : 0;
}

/** Sorts every list so the same inputs always give the same plan, digest, and ID. */
export function normalizeKnowledgeStoreMigrationPlanBody(
  body: KnowledgeStoreMigrationPlanBody,
): KnowledgeStoreMigrationPlanBody {
  return {
    ...body,
    items: [...body.items]
      .map((item) => ({ ...item, companions: [...item.companions].sort() }))
      .sort(byPath),
    history: [...body.history]
      .map((entry) => ({ ...entry, commits: [...entry.commits] }))
      .sort((left, right) => (left.itemId < right.itemId ? -1 : 1)),
    inboundLinks: [...body.inboundLinks].sort((left, right) =>
      left.document !== right.document
        ? left.document < right.document
          ? -1
          : 1
        : left.target < right.target
          ? -1
          : left.target > right.target
            ? 1
            : 0,
    ),
    publicationPullRequests: [...body.publicationPullRequests].sort(
      (left, right) => left.number - right.number,
    ),
    pendingCandidateIds: [...new Set(body.pendingCandidateIds)].sort(),
  };
}

/** The plan with its ID: `kmp_` and the first 24 hex digits of its body's digest. */
export function knowledgeStoreMigrationPlan(
  body: KnowledgeStoreMigrationPlanBody,
): KnowledgeStoreMigrationPlan {
  const normalized = normalizeKnowledgeStoreMigrationPlanBody(body);
  const digest = sha256(canonicalJson(normalized));
  return {
    planId: `kmp_${digest.slice("sha256:".length, "sha256:".length + 24)}`,
    ...normalized,
  };
}

/** The plan document's bytes, which CAS stores; the digest of these is the plan's `planDigest`. */
export function knowledgeStoreMigrationPlanBytes(plan: KnowledgeStoreMigrationPlan): Uint8Array {
  return new TextEncoder().encode(canonicalJson(plan));
}

/** Reads a plan document from its bytes, refusing one whose ID does not match its body. */
export function parseKnowledgeStoreMigrationPlan(bytes: Uint8Array): KnowledgeStoreMigrationPlan {
  const value = JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes)) as
    KnowledgeStoreMigrationPlan | undefined;
  if (
    value?.schemaVersion !== 1 ||
    typeof value.planId !== "string" ||
    !Array.isArray(value.items) ||
    !Array.isArray(value.history) ||
    !Array.isArray(value.inboundLinks) ||
    !Array.isArray(value.publicationPullRequests) ||
    !Array.isArray(value.pendingCandidateIds)
  )
    throw new Error("The knowledge migration plan document is malformed.");
  const { planId, ...body } = value;
  if (knowledgeStoreMigrationPlan(body).planId !== planId)
    throw new Error("The knowledge migration plan document does not match its plan ID.");
  return value;
}

/**
 * The alias table of one applied plan: each moved item's former path, and each companion path, to
 * its item ID. Old events and epochs name rules by repository path; readers resolve them here.
 */
export function knowledgeStoreMigrationAliases(
  plan: Pick<KnowledgeStoreMigrationPlan, "items">,
): Map<string, string> {
  const aliases = new Map<string, string>();
  for (const item of plan.items) {
    aliases.set(item.path, item.itemId);
    for (const companion of item.companions) aliases.set(companion, item.itemId);
  }
  return aliases;
}

/**
 * How many times a plan was restored. Each apply of a plan after a restore is a new cycle: its
 * phase events, cleanup branch, and restore branch are that cycle's own, so a reapply is never
 * taken for the earlier one.
 */
export function knowledgeStoreMigrationCycle(
  record: { phases: readonly { phase: string }[] } | undefined,
): number {
  return record?.phases.filter((phase) => phase.phase === "restored").length ?? 0;
}

/** The store version the plan's latest apply left, which verify and restore compare against. */
export function knowledgeStoreMigrationAppliedVersion(
  record: { phases: readonly { phase: string; storeVersion: number }[] } | undefined,
): number | null {
  return record?.phases.filter((phase) => phase.phase === "applied").at(-1)?.storeVersion ?? null;
}

/** Item changes in batches the version event admits (256 changes per version). */
export const KNOWLEDGE_STORE_MIGRATION_BATCH = 256;

export function knowledgeStoreMigrationBatches<T>(items: readonly T[]): T[][] {
  const batches: T[][] = [];
  for (let index = 0; index < items.length; index += KNOWLEDGE_STORE_MIGRATION_BATCH)
    batches.push(items.slice(index, index + KNOWLEDGE_STORE_MIGRATION_BATCH));
  return batches;
}

/** The write request ID of one import batch, so applying the same plan again is the same write. */
export function knowledgeStoreMigrationRequestId(planId: string, batch: number): string {
  return `kwr_${sha256(`${planId}:${batch}`).slice("sha256:".length, "sha256:".length + 24)}`;
}
