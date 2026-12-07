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

import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeStoreMigrationCycle,
  knowledgeStoreMigrationDecision,
  sha256,
  type KnowledgeStoreMigrationPlan,
} from "@lervo/repository-knowledge";

import {
  knowledgeEffectPreflight,
  applyCommittedKnowledgeEffect,
} from "./knowledge-effect-guard.js";
import { KNOWLEDGE_EFFECT_TRAILERS, type KnowledgeEffectKind } from "./knowledge-effect-commit.js";
import { decode, knowledgeCleanupChanges } from "./knowledge-store-migration-cleanup-pull.js";
import {
  KnowledgeStoreMigrationError,
  type KnowledgeStoreMigrationContext,
} from "./knowledge-store-migration-context.js";
import {
  readBlobs,
  treeEntries,
  type KnowledgeCleanupChanges,
} from "./knowledge-store-migration-git.js";
import { proposeLinkRewrites } from "./knowledge-store-migration-link-proposals.js";
import { INVENTORY_ROOTS } from "./knowledge-store-migration-planning.js";
import { readKnowledgeStoreMigrationPlan } from "./knowledge-store-migration-records.js";
import { readKnowledgeStore } from "./knowledge-store.js";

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

/** The newest commit on `revision` that applied this effect for this tag, or null. */
export async function knowledgeLocalEffectCommit(
  root: string,
  effect: KnowledgeEffectKind,
  tag: string,
  revision = "HEAD",
): Promise<string | null> {
  const output = await git(root, [
    "log",
    "--format=%H",
    "--fixed-strings",
    "--all-match",
    `--grep=${KNOWLEDGE_EFFECT_TRAILERS.effect}: ${effect}`,
    `--grep=${KNOWLEDGE_EFFECT_TRAILERS.plan}: ${tag}`,
    revision,
  ]);
  return output?.split("\n").find((line) => line !== "") ?? null;
}

/**
 * Whether the applied plan is local and its cleanup commit for the current cycle is on neither
 * `HEAD` nor the plan's base branch. The store then holds the authority and the plan verified,
 * but the commit waited (`knowledge_store_migration_cleanup_held`, such as for a stale Git index
 * lock), so the moved files are still in the checkout; applying again commits them away. The base
 * branch counts too, so a checkout on another branch after the cleanup is not pending. A plan read
 * from the remote's base cleans up with a pull request and is never pending here.
 */
export async function knowledgeLocalCleanupPending(
  storage: KnowledgeStoreStorage,
  root: string,
): Promise<boolean> {
  const ledger = readKnowledgeStore(storage);
  const planId = ledger.appliedPlans.get(storage.manifest.projectId);
  const record = planId === undefined ? undefined : ledger.migrations.get(planId);
  if (record === undefined) return false;
  const plan = await readKnowledgeStoreMigrationPlan(storage, record);
  if (plan.baseSource !== "local") return false;
  const tag = knowledgeLocalCleanupTag(plan.planId, knowledgeStoreMigrationCycle(record));
  for (const revision of ["HEAD", `refs/heads/${plan.baseBranch}`])
    if ((await knowledgeLocalEffectCommit(root, "knowledge_store_cleanup", tag, revision)) !== null)
      return false;
  return true;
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
  // The owner runs the migration, so it commits on top of their unpushed work (pli_b0304b57).
  const hold = await knowledgeEffectPreflight(input.root, paths, { ownerCommand: true });
  if (hold !== null)
    throw held(
      `Lervo's local commit waits: ${hold.reason}${"detail" in hold ? ` (${hold.detail})` : ""}${"paths" in hold ? ` in ${hold.paths.join(", ")}` : ""}. Run the command again once it clears.`,
    );
  const { commit } = await applyCommittedKnowledgeEffect({
    repositoryRoot: input.root,
    ownerCommand: true,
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
    // Authority goes to the store with this commit, so the repository's knowledge must still be
    // what the store imported: a rule added after the plan would stop applying, and one retired
    // after it would apply again, both with no notice.
    const changed = await changedSincePlan(root, plan, at);
    if (changed.length > 0)
      throw held(
        `${changed.length} knowledge file(s) changed after plan ${plan.planId}, such as ${changed[0]!.path} (${changed[0]!.change}), and the store does not hold them as they are; nothing was committed. Restore the plan with \`lervo knowledge store restore --plan ${plan.planId}\` and apply again, so a new plan reads them.`,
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

interface ChangedKnowledge {
  path: string;
  change: "added" | "edited" | "deleted";
}

/**
 * The knowledge files `revision` holds otherwise than the plan: a planned file deleted or holding
 * other bytes than the store imported, a companion changed in any way, or a file the move would
 * take that the plan does not name. A planned file the base lacked, such as one a publication pull
 * request brought, counts only when its bytes differ from the imported ones.
 */
async function changedSincePlan(
  root: string,
  plan: KnowledgeStoreMigrationPlan,
  revision: string,
): Promise<ChangedKnowledge[]> {
  const output = await git(root, [
    "diff",
    "--name-status",
    "-z",
    "--no-renames",
    plan.baseRevision,
    revision,
    "--",
    ...INVENTORY_ROOTS,
  ]);
  if (output === null)
    throw held(`Git could not compare ${revision.slice(0, 12)} with the plan's base.`);
  const fields = output.split("\0").filter((field) => field !== "");
  const items = new Map(plan.items.map((item) => [item.path, item]));
  const companions = new Set(plan.items.flatMap((item) => item.companions));
  const changed: ChangedKnowledge[] = [];
  const present: string[] = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const [status, path] = [fields[index]!, fields[index + 1]!];
    const deleted = status === "D";
    if (items.has(path)) {
      if (deleted) changed.push({ path, change: "deleted" });
      else present.push(path);
    } else if (companions.has(path))
      changed.push({ path, change: deleted ? "deleted" : status === "A" ? "added" : "edited" });
    else if (!deleted && knowledgeStoreMigrationDecision(path)?.decision === "moves")
      changed.push({ path, change: status === "A" ? "added" : "edited" });
  }
  // Without paths, `ls-tree` would read the whole tree.
  const entries = present.length === 0 ? [] : await treeEntries(root, revision, present);
  const blobs = await readBlobs(
    root,
    entries.map((entry) => entry.blob),
  );
  for (const entry of entries)
    if (sha256(blobs.get(entry.blob)!) !== items.get(entry.path)!.contentHash)
      changed.push({ path: entry.path, change: "edited" });
  return changed.sort((left, right) => left.path.localeCompare(right.path));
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
