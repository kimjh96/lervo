// pli_b0304b57: a plan read from the checkout's own base branch, which holds commits its remote
// lacks, lands without a push. Its cleanup is a local commit of Lervo's, and so is its restore.
// The commit changes only Lervo-managed bytes: the moved files, `policy.yaml`, and the Lervo block
// of `.prettierignore`. A user-owned document that links to a moved file keeps its bytes; the
// rewritten links wait in one proposal per document, which the owner applies or declines
// (invariant 5).
import { execFile } from "node:child_process";
import { chmod, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import {
  canonicalJson,
  rewriteKnowledgeLinks,
  sha256,
  type KnowledgeStoreMigrationPlan,
} from "@lervo/repository-knowledge";

import {
  knowledgeEffectPreflight,
  applyCommittedKnowledgeEffect,
} from "./knowledge-effect-guard.js";
import { KNOWLEDGE_EFFECT_TRAILERS, type KnowledgeEffectKind } from "./knowledge-effect-commit.js";
import {
  decode,
  knowledgeCleanupChanges,
  movedTargets,
} from "./knowledge-store-migration-cleanup-pull.js";
import {
  KnowledgeStoreMigrationError,
  type KnowledgeStoreMigrationContext,
} from "./knowledge-store-migration-context.js";
import {
  readBlobs,
  treeEntries,
  type KnowledgeCleanupChanges,
} from "./knowledge-store-migration-git.js";
import {
  checkoutDigest,
  documentProposalEventId,
  documentProposalItemId,
  encodeDocumentProposal,
  type DocumentProposal,
} from "./knowledge-store-document-proposal.js";
import { readKnowledgeStoreMigrationPlan } from "./knowledge-store-migration-records.js";
import { readKnowledgeStore, writeKnowledge } from "./knowledge-store.js";

const execute = promisify(execFile);

async function git(root: string, args: string[]): Promise<string | null> {
  try {
    return (await execute("git", ["-C", root, ...args], { maxBuffer: 16 * 1024 * 1024 })).stdout;
  } catch {
    return null;
  }
}

function held(message: string): KnowledgeStoreMigrationError {
  return new KnowledgeStoreMigrationError("knowledge_store_migration_cleanup_held", message);
}

/** The plan and cycle a local commit names, as the cleanup branch would: `kmp_…` or `kmp_…-r1`. */
export function knowledgeLocalCleanupTag(planId: string, cycle: number): string {
  return cycle === 0 ? planId : `${planId}-r${cycle}`;
}

/** The newest commit on `HEAD` that applied this effect for this tag, or null. */
export async function knowledgeLocalEffectCommit(
  root: string,
  effect: KnowledgeEffectKind,
  tag: string,
): Promise<string | null> {
  const output = await git(root, [
    "log",
    "--format=%H",
    "--fixed-strings",
    "--all-match",
    `--grep=${KNOWLEDGE_EFFECT_TRAILERS.effect}: ${effect}`,
    `--grep=${KNOWLEDGE_EFFECT_TRAILERS.plan}: ${tag}`,
    "HEAD",
  ]);
  return output?.split("\n").find((line) => line !== "") ?? null;
}

async function head(root: string): Promise<string> {
  const revision = (await git(root, ["rev-parse", "--verify", "HEAD^{commit}"]))?.trim();
  if (revision === undefined || revision === "") throw held("The checkout has no commit.");
  return revision;
}

/** Writes and removes exactly the changed paths in the checkout. */
async function writeChanges(root: string, changes: KnowledgeCleanupChanges): Promise<void> {
  for (const path of changes.remove) await rm(join(root, path), { force: true });
  for (const [path, value] of changes.write) {
    const target = join(root, path);
    await mkdir(dirname(target), { recursive: true });
    await rm(target, { force: true });
    if (typeof value === "string") await writeFile(target, value);
    else if (value.mode === "120000") await symlink(decode(value.bytes), target);
    else {
      await writeFile(target, value.bytes);
      if (value.mode === "100755") await chmod(target, 0o755);
    }
  }
}

/** Applies the changes as one local commit of Lervo's, or says why it waits. */
async function commitLocally(input: {
  root: string;
  changes: KnowledgeCleanupChanges;
  effect: KnowledgeEffectKind;
  tag: string;
  reason: string;
  crossCheck: string;
}): Promise<string | null> {
  const paths = [...input.changes.remove, ...input.changes.write.keys()];
  const hold = await knowledgeEffectPreflight(input.root, paths);
  if (hold !== null)
    throw held(
      `Lervo's local commit waits: ${hold.reason}${"detail" in hold ? ` (${hold.detail})` : ""}${"paths" in hold ? ` in ${hold.paths.join(", ")}` : ""}. Run the command again once it clears.`,
    );
  const { commit } = await applyCommittedKnowledgeEffect({
    repositoryRoot: input.root,
    paths,
    notice: {
      effect: input.effect,
      planId: input.tag,
      reason: input.reason,
      crossCheck: input.crossCheck,
    },
    apply: () => writeChanges(input.root, input.changes),
  });
  return commit.status === "committed" ? commit.after : null;
}

export interface KnowledgeLocalCleanup {
  /** The cleanup commit; an earlier run's when the checkout already holds it. */
  commit: string | null;
  /** User-owned documents whose links to moved files wait in a proposal for the owner. */
  linkProposals: string[];
}

/**
 * Commits the cleanup of a local plan on the checkout's base branch. The checkout must hold the
 * plan's base, and each moved file must still hold the bytes the store imported, so no edit made
 * since the plan is deleted with it. Run again, it finds its commit and changes nothing.
 */
export async function commitKnowledgeCleanupLocally(
  context: KnowledgeStoreMigrationContext,
  plan: KnowledgeStoreMigrationPlan,
  cycle: number,
): Promise<KnowledgeLocalCleanup> {
  const root = context.repositoryRoot;
  const tag = knowledgeLocalCleanupTag(plan.planId, cycle);
  const done = await knowledgeLocalEffectCommit(root, "knowledge_store_cleanup", tag);
  const at = await head(root);
  if (done === null) {
    if ((await git(root, ["merge-base", "--is-ancestor", plan.baseRevision, at])) === null)
      throw held(
        `The checkout's branch does not hold the base ${plan.baseRevision.slice(0, 12)} plan ${plan.planId} read; switch to ${plan.baseBranch} and run it again.`,
      );
    const edited = await editedSincePlan(root, plan, at);
    if (edited.length > 0)
      throw held(
        `${edited.length} moved file(s) changed since plan ${plan.planId}, such as ${edited[0]}; plan the move again.`,
      );
  }
  const commit =
    done ??
    (await commitLocally({
      root,
      changes: await knowledgeCleanupChanges(root, plan, { revision: at, rewriteLinks: false }),
      effect: "knowledge_store_cleanup",
      tag,
      reason: `plan ${plan.planId} moved ${plan.items.length} item(s) to the Lervo store from the checkout's own ${plan.baseBranch}, which its remote lacks`,
      crossCheck: "the store imported each removed file's exact bytes under the plan",
    }));
  return { commit, linkProposals: await proposeLinkRewrites(context, plan) };
}

/** Moved files whose bytes at `revision` are not the ones the store imported. */
async function editedSincePlan(
  root: string,
  plan: KnowledgeStoreMigrationPlan,
  revision: string,
): Promise<string[]> {
  const entries = await treeEntries(
    root,
    revision,
    plan.items.map((item) => item.path),
  );
  const blobs = await readBlobs(
    root,
    entries.map((entry) => entry.blob),
  );
  const at = new Map(entries.map((entry) => [entry.path, blobs.get(entry.blob)]));
  return plan.items
    .filter((item) => {
      const bytes = at.get(item.path);
      return bytes !== undefined && sha256(bytes) !== item.contentHash;
    })
    .map((item) => item.path)
    .sort();
}

/**
 * One proposal per user-owned document whose links name a moved file, with those links rewritten
 * as `lervo:<kind>/<item-id>`. The owner applies or declines it with `lervo knowledge proposal`;
 * a document already proposed so is left as it is.
 */
async function proposeLinkRewrites(
  context: KnowledgeStoreMigrationContext,
  plan: KnowledgeStoreMigrationPlan,
): Promise<string[]> {
  const root = context.repositoryRoot;
  const documents = [...new Set(plan.inboundLinks.map((link) => link.document))].sort();
  if (documents.length === 0) return [];
  const at = await head(root);
  const entries = await treeEntries(root, at, documents);
  const blobs = await readBlobs(
    root,
    entries.map((entry) => entry.blob),
  );
  const targets = movedTargets(plan);
  const { storage } = context;
  const stored = readKnowledgeStore(storage);
  const changes: { itemId: string; kind: "document_proposal"; contentHash: string }[] = [];
  const contents = new Map<string, Uint8Array>();
  const events: { type: "knowledge.proposal.recorded"; payload: Record<string, unknown> }[] = [];
  const proposed: string[] = [];
  for (const entry of entries) {
    const before = blobs.get(entry.blob);
    if (before === undefined || targets.has(entry.path)) continue;
    const after = Buffer.from(rewriteKnowledgeLinks(entry.path, decode(before), targets));
    if (after.equals(before)) continue;
    proposed.push(entry.path);
    const baseHash = sha256(before);
    const itemId = documentProposalItemId(entry.path, baseHash);
    const proposal: DocumentProposal = {
      schemaVersion: 1,
      path: entry.path,
      baseHash,
      contentHash: sha256(after),
      checkoutDigest: checkoutDigest(root),
      kinds: ["canonicalization"],
    };
    const encoded = encodeDocumentProposal(proposal);
    if (stored.items.get(itemId)?.contentHash === sha256(encoded)) continue;
    await storage.artifacts.put(before);
    await storage.artifacts.put(after);
    contents.set(sha256(encoded), encoded);
    changes.push({ itemId, kind: "document_proposal", contentHash: sha256(encoded) });
    events.push({
      type: "knowledge.proposal.recorded",
      payload: {
        projectId: storage.manifest.projectId,
        proposalId: documentProposalEventId(itemId),
        documentPathDigest: sha256(entry.path),
        kind: "canonicalization",
        state: "stored",
      },
    });
  }
  if (changes.length === 0) return proposed;
  const decision = await writeKnowledge(storage, {
    request: {
      requestId: `kwr_${sha256(canonicalJson({ plan: plan.planId, changes })).slice(7, 31)}`,
      origin: "lervo",
      baseVersion: stored.version,
      afterRequestIds: [],
      changes,
    },
    contents,
    writer: "local",
    now: context.now?.() ?? new Date(),
    withVersion: () => events,
  });
  if (decision.outcome === "rejected")
    throw held(
      `The proposals for links to moved files were not stored (${decision.failureCode}); run it again.`,
    );
  return proposed;
}

/**
 * Restores a local plan with one local commit: every path the cleanup commit changed goes back to
 * its bytes before it, and `extra` (the backed-up files and what the store changed since apply)
 * is written over that. A path changed again after the cleanup keeps its bytes and stops it.
 */
export async function restoreKnowledgeCleanupLocally(input: {
  context: KnowledgeStoreMigrationContext;
  plan: KnowledgeStoreMigrationPlan;
  cycle: number;
  extra: KnowledgeCleanupChanges;
}): Promise<string | null> {
  const root = input.context.repositoryRoot;
  const tag = knowledgeLocalCleanupTag(input.plan.planId, input.cycle);
  const done = await knowledgeLocalEffectCommit(root, "knowledge_store_restore", tag);
  if (done !== null) return done;
  const cleanup = await knowledgeLocalEffectCommit(root, "knowledge_store_cleanup", tag);
  // Before the cleanup commit the files are all there; only what the store changed is written.
  if (cleanup === null)
    return input.extra.remove.length === 0 && input.extra.write.size === 0
      ? null
      : commitLocally({
          root,
          changes: input.extra,
          effect: "knowledge_store_restore",
          tag,
          reason: `plan ${input.plan.planId} returns what the Lervo store changed since apply`,
          crossCheck: "writes the store's own items as the restore pull request would",
        });
  const listed = (await git(root, ["diff", "--name-only", "-z", `${cleanup}^`, cleanup])) ?? "";
  const paths = listed.split("\0").filter((path) => path !== "");
  const later = (await git(root, ["diff", "--name-only", "-z", cleanup, "HEAD", "--", ...paths]))
    ?.split("\0")
    .filter((path) => path !== "");
  if (later === undefined || later.length > 0)
    throw held(
      `${later?.length ?? "Some"} path(s) the cleanup commit changed changed again after it${later?.[0] === undefined ? "" : `, such as ${later[0]}`}; restore them by hand or revert ${cleanup.slice(0, 12)}.`,
    );
  const before = await treeEntries(root, `${cleanup}^`, paths);
  const blobs = await readBlobs(
    root,
    before.map((entry) => entry.blob),
  );
  const write = new Map<string, string | { bytes: Uint8Array; mode: string }>();
  for (const entry of before)
    write.set(entry.path, { bytes: new Uint8Array(blobs.get(entry.blob)!), mode: entry.mode });
  const existed = new Set(before.map((entry) => entry.path));
  const remove = paths.filter((path) => !existed.has(path));
  for (const [path, value] of input.extra.write) write.set(path, value);
  for (const path of input.extra.remove) write.delete(path);
  return commitLocally({
    root,
    changes: { remove: [...new Set([...remove, ...input.extra.remove])], write },
    effect: "knowledge_store_restore",
    tag,
    reason: `plan ${input.plan.planId} returns this repository's knowledge from the Lervo store`,
    crossCheck: `reverts Lervo's own cleanup commit ${cleanup.slice(0, 12)} byte for byte`,
  });
}

/** The owner's documents whose link proposals from an applied local plan still wait. */
export interface WaitingLinkProposals {
  planId: string;
  documents: string[];
  /** When the oldest of them was stored. */
  since: string;
}

/**
 * Of the proposals `inspectDocumentProposals` read, those the applied local plan stored for links
 * to moved files that are still pending, as one entry for the owner's list; null when none wait.
 */
export async function waitingLinkProposals(
  storage: KnowledgeStoreMigrationContext["storage"],
  proposals: readonly { path: string; pending: boolean; storedAt: string }[],
): Promise<WaitingLinkProposals | null> {
  const ledger = readKnowledgeStore(storage);
  const planId = ledger.appliedPlans.get(storage.manifest.projectId);
  const record = planId === undefined ? undefined : ledger.migrations.get(planId);
  if (record === undefined) return null;
  const plan = await readKnowledgeStoreMigrationPlan(storage, record);
  if (plan.baseSource !== "local") return null;
  const linked = new Set(plan.inboundLinks.map((link) => link.document));
  const waiting = proposals
    .filter((proposal) => proposal.pending && linked.has(proposal.path))
    .sort((left, right) => left.storedAt.localeCompare(right.storedAt));
  if (waiting.length === 0) return null;
  return {
    planId: plan.planId,
    documents: [...new Set(waiting.map((proposal) => proposal.path))].sort(),
    since: waiting[0]!.storedAt,
  };
}
