// The plan phase of the knowledge store migration (migration.md "Phases", step 1). It reads the
// base branch, open publication pull requests, this host's learned-skill records and capture
// queue, and the store; it changes nothing in the repository or the checkout.
import { loadDocumentRegistry } from "@lervo/project";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeInboundLinks,
  knowledgeStoreMigrationDecision,
  knowledgeStoreMigrationItemId,
  knowledgeStoreMigrationPlan,
  knowledgeRuleTitle,
  knowledgeSkillSummary,
  listDurableInstructionCandidates,
  sha256,
  type KnowledgeItemKind,
  type KnowledgeStoreMigrationBlocker,
  type KnowledgeStoreMigrationItem,
  type KnowledgeStoreMigrationPlan,
  type KnowledgeStoreMigrationSource,
} from "@lervo/repository-knowledge";

import type { KnowledgeStoreIdentityKey } from "./knowledge-store-identity.js";
import {
  migrationBaseRevision,
  openPublicationPullRequests,
} from "./knowledge-store-migration-base.js";
import { checkoutKnowledgeBlockers } from "./knowledge-store-migration-checkout.js";
import type { KnowledgeStoreMigrationForge } from "./knowledge-store-migration-forge.js";
import {
  changedPaths,
  fetchRemoteRevision,
  fetchRevision,
  filesHistory,
  readBlobs,
  treeEntries,
  type GitTreeEntry,
} from "./knowledge-store-migration-git.js";
import { readPracticeState } from "./practice-store.js";

const MAXIMUM_ITEM_BYTES = 64 * 1024;
export const INVENTORY_ROOTS = [
  ".lervo",
  "docs/instructions/generated",
  "docs/knowledge",
  ".agents/skills",
  ".claude/skills",
];
const SYMLINK_MODE = "120000";

export interface KnowledgeStoreMigrationPlanning {
  plan: KnowledgeStoreMigrationPlan;
  blockers: KnowledgeStoreMigrationBlocker[];
  /** Each planned item's bytes by content hash; apply imports these. */
  contents: Map<string, Uint8Array>;
  /**
   * For a plan read from the checkout's own branch: knowledge files only the remote's copy holds,
   * which the plan does not move. Retired rules show up here; anything else is worth a look.
   */
  remoteOnly: string[];
}

interface PlanningInput {
  /** The checkout whose base branch moves. */
  repositoryRoot: string;
  /** Where this host keeps the checkout's Lervo state: learned-skill records and the queue. */
  evidenceRoot: string;
  storage: KnowledgeStoreStorage;
  forge: KnowledgeStoreMigrationForge;
  identity: KnowledgeStoreIdentityKey;
  remote: string;
  baseBranch: string;
}

interface Located {
  entry: GitTreeEntry;
  kind: KnowledgeItemKind;
  from: KnowledgeStoreMigrationSource;
  revision: string;
}

/**
 * Which learned skills Lervo generated: those this host's practice state records with the same
 * content hash. ADR-0694 retired the Hub, so this host's records are the only ones; a skill no
 * record proves is user-owned and stays.
 */
async function generatedSkillHashes(evidenceRoot: string): Promise<Map<string, string>> {
  const state = await readPracticeState(evidenceRoot);
  return new Map(state.generated.map((skill) => [skill.path, skill.versionHash]));
}

/** Paths under the publication root the document registry records as Lervo-generated. */
async function generatedDocumentPaths(repositoryRoot: string): Promise<Set<string>> {
  const registry = await loadDocumentRegistry(repositoryRoot).catch(() => null);
  const paths = new Set<string>();
  for (const record of Object.values(registry?.documents ?? {}))
    if (record.ownership.mode === "lervo_generated") paths.add(record.path);
  return paths;
}

/** A skill moves whole or not at all: its directory holds only `SKILL.md`. */
function skillDirectoryOnlyHoldsSkill(path: string, entries: readonly GitTreeEntry[]): boolean {
  const directory = path.slice(0, -"SKILL.md".length);
  return entries.every((entry) => !entry.path.startsWith(directory) || entry.path === path);
}

function classify(
  entries: readonly GitTreeEntry[],
  input: { generatedDocuments: Set<string>; revision: string; from: KnowledgeStoreMigrationSource },
  blockers: KnowledgeStoreMigrationBlocker[],
): { located: Located[]; skillCandidates: Located[] } {
  const located: Located[] = [];
  const skillCandidates: Located[] = [];
  for (const entry of entries) {
    const decision = knowledgeStoreMigrationDecision(entry.path);
    if (decision === null || decision.decision === "stays") continue;
    if (decision.decision === "unlisted") {
      if (!blockers.some((blocker) => blocker.path === decision.root))
        blockers.push({ code: "knowledge_store_migration_root_unlisted", path: decision.root });
      continue;
    }
    const item = { entry, kind: decision.kind, from: input.from, revision: input.revision };
    if (decision.decision === "moves") located.push(item);
    else if (decision.kind === "learned_skill") {
      if (
        entry.path.startsWith(".agents/skills/") &&
        entry.path.endsWith("/SKILL.md") &&
        entry.mode !== SYMLINK_MODE &&
        skillDirectoryOnlyHoldsSkill(entry.path, entries)
      )
        skillCandidates.push(item);
    } else if (input.generatedDocuments.has(entry.path)) located.push(item);
  }
  return { located, skillCandidates };
}

/** Files the move would take that the remote's base holds and the checkout's own base lacks. */
async function remoteOnlyKnowledge(input: PlanningInput, local: Set<string>): Promise<string[]> {
  const remoteRef = `refs/remotes/${input.remote}/${input.baseBranch}`;
  const entries = await treeEntries(input.repositoryRoot, remoteRef, INVENTORY_ROOTS).catch(
    () => [],
  );
  return entries
    .map((entry) => entry.path)
    .filter(
      (path) => !local.has(path) && knowledgeStoreMigrationDecision(path)?.decision === "moves",
    )
    .sort();
}

/**
 * The paths a pull request changes that its own base held and the local base deleted, such as a
 * rule the owner retired locally: importing the change would bring it back (pli_decf54ef).
 */
async function retiredLocally(
  root: string,
  pullBase: string,
  changes: { changed: string[] },
  localPaths: ReadonlySet<string>,
): Promise<string[]> {
  const candidates = changes.changed.filter((path) => !localPaths.has(path));
  if (candidates.length === 0) return [];
  const atPullBase = await treeEntries(root, pullBase, candidates);
  return atPullBase.map((entry) => entry.path).sort();
}

/** The open publication pull requests' changes over the base, which the plan imports. */
async function publicationChanges(
  input: PlanningInput,
  /** The commit each pull request's changes are read against; a failure blocks that pull request. */
  pullBase: () => Promise<string>,
  generatedDocuments: Set<string>,
  blockers: KnowledgeStoreMigrationBlocker[],
  /** A local plan's base paths: a pull request may not change one the base deleted. */
  localPaths: ReadonlySet<string> | null,
): Promise<{
  pullRequests: { number: number; headRevision: string }[];
  located: Located[];
  deleted: Set<string>;
}> {
  const pullRequests = await openPublicationPullRequests(input);
  const located: Located[] = [];
  const deleted = new Set<string>();
  for (const pull of pullRequests) {
    try {
      await fetchRevision(input.repositoryRoot, input.remote, pull.headRevision);
      const base = await pullBase();
      const changes = await changedPaths(
        input.repositoryRoot,
        base,
        pull.headRevision,
        INVENTORY_ROOTS,
      );
      if (localPaths !== null) {
        const retired = await retiredLocally(input.repositoryRoot, base, changes, localPaths);
        for (const path of retired)
          blockers.push({ code: "knowledge_store_migration_publication_retired_locally", path });
        if (retired.length > 0) continue;
      }
      for (const path of changes.deleted) deleted.add(path);
      if (changes.changed.length === 0) continue;
      const entries = await treeEntries(input.repositoryRoot, pull.headRevision, changes.changed);
      const from: KnowledgeStoreMigrationSource = {
        source: "publication_pull_request",
        pullRequest: pull.number,
        headRevision: pull.headRevision,
      };
      located.push(
        ...classify(entries, { generatedDocuments, revision: pull.headRevision, from }, blockers)
          .located,
      );
    } catch {
      blockers.push({
        code: "knowledge_store_migration_publication_unreadable",
        path: `#${pull.number}`,
      });
    }
  }
  return {
    pullRequests: pullRequests.map((pull) => ({
      number: pull.number,
      headRevision: pull.headRevision,
    })),
    located,
    deleted,
  };
}

function titleOf(kind: KnowledgeItemKind, bytes: Uint8Array): string | null {
  if (kind !== "owner_rule" && kind !== "learned_skill") return null;
  const text = new TextDecoder("utf8").decode(bytes);
  return kind === "owner_rule"
    ? knowledgeRuleTitle(text)
    : (knowledgeSkillSummary(text)?.name ?? null);
}

/** Plans one repository's move; `blockers` lists every reason it cannot apply as planned. */
export async function collectKnowledgeStoreMigrationPlan(
  input: PlanningInput,
): Promise<KnowledgeStoreMigrationPlanning> {
  const blockers: KnowledgeStoreMigrationBlocker[] = [];
  const fetched = await migrationBaseRevision(input.repositoryRoot, input.remote, input.baseBranch);
  const baseRevision = fetched.revision;
  const generatedDocuments = await generatedDocumentPaths(input.repositoryRoot);
  const baseEntries = await treeEntries(input.repositoryRoot, baseRevision, INVENTORY_ROOTS);
  const base = classify(
    baseEntries,
    { generatedDocuments, revision: baseRevision, from: { source: "base_tree" } },
    blockers,
  );
  // An open publication pull request targets the remote's base branch, so its own changes are
  // read against that. A local base diverged from it long ago (pli_decf54ef): against it, rules the
  // remote added and the owner retired locally would read as the pull request's and come back.
  const pullBase = fetched.local
    ? () => fetchRemoteRevision(input.repositoryRoot, input.remote, input.baseBranch)
    : async () => baseRevision;
  const publication = await publicationChanges(
    input,
    pullBase,
    generatedDocuments,
    blockers,
    fetched.local ? new Set(baseEntries.map((entry) => entry.path)) : null,
  );
  const byPath = new Map<string, Located>();
  for (const item of [...base.located, ...base.skillCandidates, ...publication.located])
    byPath.set(item.entry.path, item);
  for (const path of publication.deleted) byPath.delete(path);
  const blobs = await readBlobs(
    input.repositoryRoot,
    [...byPath.values()].map((item) => item.entry.blob),
  );
  const generatedSkills = await generatedSkillHashes(input.evidenceRoot);
  const items: KnowledgeStoreMigrationItem[] = [];
  const contents = new Map<string, Uint8Array>();
  const seen = new Map<string, string>();
  for (const located of [...byPath.values()]) {
    const { entry, kind } = located;
    const bytes = new Uint8Array(blobs.get(entry.blob) ?? Buffer.alloc(0));
    const contentHash = sha256(bytes);
    // A skill moves only where a record proves Lervo generated these exact bytes.
    if (kind === "learned_skill" && generatedSkills.get(entry.path) !== contentHash) continue;
    const itemId = knowledgeStoreMigrationItemId(kind, entry.path);
    if (itemId === null) {
      blockers.push({ code: "knowledge_store_migration_item_unidentifiable", path: entry.path });
      continue;
    }
    if (bytes.byteLength > MAXIMUM_ITEM_BYTES) {
      blockers.push({ code: "knowledge_store_migration_item_too_large", path: entry.path });
      continue;
    }
    if (seen.has(itemId)) {
      blockers.push({ code: "knowledge_store_migration_item_duplicate", path: entry.path });
      continue;
    }
    seen.set(itemId, entry.path);
    contents.set(contentHash, bytes);
    const skillLink =
      kind === "learned_skill" ? `.claude/skills/${entry.path.split("/")[2]}` : undefined;
    items.push({
      itemId,
      kind,
      path: entry.path,
      contentHash,
      byteCount: bytes.byteLength,
      title: titleOf(kind, bytes),
      from: located.from,
      companions:
        skillLink !== undefined && baseEntries.some((other) => other.path === skillLink)
          ? [skillLink]
          : [],
    });
  }
  blockers.push(...(await checkoutKnowledgeBlockers(input.repositoryRoot, baseRevision, items)));
  const history = await planHistory(input, items, byPath);
  const inboundLinks = await planInboundLinks(input.repositoryRoot, baseRevision, items);
  const pendingCandidateIds = (await listDurableInstructionCandidates(input.evidenceRoot)).map(
    (candidate) => candidate.candidateId,
  );
  const plan = knowledgeStoreMigrationPlan({
    schemaVersion: 1,
    projectId: input.storage.manifest.projectId,
    repositoryId: input.storage.manifest.projectId,
    baseBranch: input.baseBranch,
    baseRevision,
    // Only a local base is named, so a plan read from the remote keeps the ID it always had.
    ...(fetched.local ? { baseSource: "local" as const } : {}),
    items,
    history,
    inboundLinks,
    publicationPullRequests: publication.pullRequests,
    pendingCandidateIds,
  });
  const remoteOnly = fetched.local
    ? await remoteOnlyKnowledge(input, new Set(baseEntries.map((entry) => entry.path)))
    : [];
  return { plan, blockers, contents, remoteOnly };
}

/** Each moved file's commits on the revision it moves from, with the author as an HMAC only. */
async function planHistory(
  input: PlanningInput,
  items: readonly KnowledgeStoreMigrationItem[],
  located: ReadonlyMap<string, Located>,
): Promise<KnowledgeStoreMigrationPlan["history"]> {
  const byRevision = new Map<string, string[]>();
  for (const item of items) {
    const revision = located.get(item.path)!.revision;
    byRevision.set(revision, [...(byRevision.get(revision) ?? []), item.path]);
  }
  const histories = new Map<string, Awaited<ReturnType<typeof filesHistory>>>();
  for (const [revision, paths] of byRevision)
    histories.set(revision, await filesHistory(input.repositoryRoot, revision, paths));
  return items.map((item) => ({
    itemId: item.itemId,
    commits: (histories.get(located.get(item.path)!.revision)!.get(item.path) ?? []).map(
      (commit) => ({
        sha: commit.sha,
        committedAt: commit.committedAt,
        authorIdentityHash: input.identity.hash(commit.authorEmail),
        identityKeyId: input.identity.keyId,
      }),
    ),
  }));
}

/** Every Markdown document on the base branch that links to a planned item. */
async function planInboundLinks(
  repositoryRoot: string,
  baseRevision: string,
  items: readonly KnowledgeStoreMigrationItem[],
): Promise<KnowledgeStoreMigrationPlan["inboundLinks"]> {
  const moved = new Map<string, string>();
  for (const item of items) {
    moved.set(item.path, item.itemId);
    for (const companion of item.companions) moved.set(companion, item.itemId);
  }
  const documents = (await treeEntries(repositoryRoot, baseRevision, ["."])).filter(
    (entry) => entry.path.endsWith(".md") && entry.mode !== SYMLINK_MODE && !moved.has(entry.path),
  );
  const blobs = await readBlobs(
    repositoryRoot,
    documents.map((entry) => entry.blob),
  );
  return documents.flatMap((entry) =>
    knowledgeInboundLinks(
      entry.path,
      new TextDecoder("utf8").decode(blobs.get(entry.blob) ?? Buffer.alloc(0)),
      (path) => moved.has(path),
    ).map((link) => ({ document: entry.path, ...link, itemId: moved.get(link.targetPath)! })),
  );
}
