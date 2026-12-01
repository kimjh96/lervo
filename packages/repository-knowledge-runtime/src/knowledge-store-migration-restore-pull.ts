// The restore pull requests of a knowledge store migration (migration.md "Rollback"). The restore
// pull request reverts a merged cleanup and writes back what the store changed since apply. The
// store keeps the authority until the repository holds all of it, so owner rules can still be
// stated in the store meanwhile: each run compares what the store changed with what the open
// restore branch, or after it merged the base branch, holds. An open branch is rebuilt; after the
// merge, a follow-up pull request carries the rest. Only a base branch that holds everything lets
// restore record the move back.
import type { KnowledgeStoreMigrationPlan } from "@lervo/repository-knowledge";

import { knowledgeRestoreBranch } from "./knowledge-store-migration-cleanup-pull.js";
import {
  remoteOf,
  type KnowledgeStoreMigrationContext,
} from "./knowledge-store-migration-context.js";
import type { KnowledgeStoreMigrationPullRequest } from "./knowledge-store-migration-forge.js";
import {
  fetchBaseRevision,
  pushCleanupBranch,
  readBlobs,
  treeEntries,
  type KnowledgeCleanupChanges,
} from "./knowledge-store-migration-git.js";
import type { KnowledgeStoreMigrationBackupFile } from "./knowledge-store-migration-records.js";
import type { KnowledgeRestoreCarry } from "./knowledge-store-migration-restore-carry.js";

type BackupFile = KnowledgeStoreMigrationBackupFile & { bytes: Uint8Array };
type Changes = KnowledgeCleanupChanges & {
  write: ReadonlyMap<string, { bytes: Uint8Array; mode: string }>;
};

const TITLE = "chore: restore Lervo knowledge to the repository";

/**
 * What the restore pull request writes: the base branch's backed-up files after a merged cleanup,
 * then what the store changed since apply over them.
 */
function restoreChanges(
  files: readonly BackupFile[] | null,
  carry: KnowledgeRestoreCarry,
): Changes {
  const write = new Map<string, { bytes: Uint8Array; mode: string }>();
  for (const file of files ?? []) write.set(file.path, { bytes: file.bytes, mode: file.mode });
  for (const [path, file] of carry.write) write.set(path, file);
  for (const path of carry.remove) write.delete(path);
  return { remove: carry.remove, write };
}

export function carriesAnything(carry: KnowledgeRestoreCarry): boolean {
  return carry.write.size > 0 || carry.remove.length > 0;
}

function restorePullRequestBody(
  planId: string,
  kind: "restore" | "revert" | "follow_up",
  carry: KnowledgeRestoreCarry,
): string {
  const notCarried = new Map<string, number>();
  for (const item of carry.notCarried)
    notCarried.set(item.reason, (notCarried.get(item.reason) ?? 0) + 1);
  return [
    "## Summary",
    "",
    kind === "follow_up"
      ? `Writes back what the Lervo store changed after the restore pull request of plan \`${planId}\` was built and before the repository took its knowledge back.`
      : `Returns this repository's knowledge from the Lervo store (plan \`${planId}\`).${kind === "revert" ? " It reverts the merged cleanup and writes every file moved from the base branch back byte for byte from its backup." : ""}`,
    ...(carry.ruleIds.length === 0
      ? []
      : [
          "",
          `It writes back ${carry.ruleIds.length} owner rule(s) whose text or lifecycle changed in the store since the move, with the state and weight the store delivers each under in its frontmatter: ${carry.ruleIds.join(", ")}.`,
        ]),
    ...(carry.skills.length === 0
      ? []
      : [
          "",
          `It writes back ${carry.skills.length} learned skill(s) the store changed since the move: ${carry.skills.join(", ")}.`,
        ]),
    ...(notCarried.size === 0
      ? []
      : [
          "",
          "The store changed these since the move and keeps them in its history; this pull request does not write them:",
          "",
          ...[...notCarried].sort().map(([reason, count]) => `- \`${reason}\`: ${count}`),
          ...(notCarried.has("in_publication_pull_request")
            ? [
                "",
                "An item counted as `in_publication_pull_request` was removed in the store, but the publication pull request it came from still holds it. Restore reopens that pull request, and merging it brings the item back.",
              ]
            : []),
        ]),
    "",
    `The store authority stays \`store\` until this merges; then \`lervo knowledge store restore --plan ${planId}\` records the restore and returns the repository to \`repository\` authority.`,
  ].join("\n");
}

function empty(changes: Changes): boolean {
  return changes.write.size === 0 && changes.remove.length === 0;
}

/** The part of `changes` that `revision` does not hold: other or missing bytes, or a kept path. */
async function missingAt(root: string, revision: string, changes: Changes): Promise<Changes> {
  const paths = [...changes.write.keys(), ...changes.remove];
  if (paths.length === 0) return changes;
  const wanted = new Set(paths);
  const entries = new Map(
    (await treeEntries(root, revision, paths))
      .filter((entry) => wanted.has(entry.path))
      .map((entry) => [entry.path, entry]),
  );
  const blobs = await readBlobs(
    root,
    [...entries.values()].map((entry) => entry.blob),
  );
  const write = new Map(
    [...changes.write].filter(([path, file]) => {
      const entry = entries.get(path);
      const held = entry === undefined ? undefined : blobs.get(entry.blob);
      return held === undefined || entry!.mode !== file.mode || !held.equals(file.bytes);
    }),
  );
  return { write, remove: changes.remove.filter((path) => entries.has(path)) };
}

export interface KnowledgeRestorePullRequestsInput {
  context: KnowledgeStoreMigrationContext;
  plan: KnowledgeStoreMigrationPlan;
  cycle: number;
  carry: KnowledgeRestoreCarry;
  /** The merged cleanup's merge commit to revert, or null while the cleanup never merged. */
  revert: string | null;
  backedUpFiles: () => Promise<BackupFile[]>;
  /** Runs once before the restore branch is first pushed, such as closing an open cleanup. */
  beforeFirstPush: () => Promise<void>;
}

/**
 * Opens, updates, or follows up the restore pull request until the base branch holds what the
 * store changed since apply; `base_holds_carry` once it does.
 */
export async function advanceKnowledgeRestorePullRequests(
  input: KnowledgeRestorePullRequestsInput,
): Promise<
  | "base_holds_carry"
  | { state: "restore_opened" | "restore_pending"; pullRequest: KnowledgeStoreMigrationPullRequest }
> {
  const { context, plan, carry } = input;
  const root = context.repositoryRoot;
  const remote = remoteOf(context);
  const branch = knowledgeRestoreBranch(plan.planId, input.cycle);
  const push = async (target: string, revision: string, changes: Changes, revert: string | null) =>
    pushCleanupBranch({
      repositoryRoot: root,
      remote,
      baseRevision: revision,
      branch: target,
      ...(revert === null ? {} : { revert }),
      message: [
        TITLE,
        "",
        `Restores the files plan ${plan.planId} moved to the Lervo store, byte for byte,`,
        "and writes back each owner rule and learned skill the store changed since the move,",
        "with the lifecycle the store delivers each rule under.",
      ].join("\n"),
      changes,
    });
  const full = async () =>
    restoreChanges(input.revert === null ? null : await input.backedUpFiles(), carry);
  const restore = await context.forge.pullRequest(branch);
  if (restore?.state === "open") {
    // Rebuilt from the current base when the store changed after the branch was pushed.
    const head = await fetchBaseRevision(root, remote, branch);
    if (!empty(await missingAt(root, head, restoreChanges(null, carry))))
      await push(
        branch,
        await fetchBaseRevision(root, remote, plan.baseBranch),
        await full(),
        input.revert,
      );
    return { state: "restore_pending", pullRequest: restore };
  }
  if (restore?.state !== "merged") {
    await input.beforeFirstPush();
    await push(
      branch,
      await fetchBaseRevision(root, remote, plan.baseBranch),
      await full(),
      input.revert,
    );
    return {
      state: "restore_opened",
      pullRequest: await context.forge.createPullRequest({
        headBranch: branch,
        baseBranch: plan.baseBranch,
        title: TITLE,
        body: restorePullRequestBody(
          plan.planId,
          input.revert === null ? "restore" : "revert",
          carry,
        ),
      }),
    };
  }
  // The restore merged. What the store changed after its branch was pushed goes in a follow-up,
  // built from the base branch, which no longer needs the revert or the backup.
  const followUpBranch = `${branch}-carry`;
  const followUp = await context.forge.pullRequest(followUpBranch);
  const base = await fetchBaseRevision(root, remote, plan.baseBranch);
  const missing = await missingAt(root, base, restoreChanges(null, carry));
  if (empty(missing)) {
    if (followUp?.state === "open")
      await context.forge.closePullRequest(
        followUp.number,
        `The base branch now holds everything this pull request carried (plan ${plan.planId}).`,
      );
    return "base_holds_carry";
  }
  if (followUp?.state === "open") {
    const head = await fetchBaseRevision(root, remote, followUpBranch);
    if (!empty(await missingAt(root, head, missing)))
      await push(followUpBranch, base, missing, null);
    return { state: "restore_pending", pullRequest: followUp };
  }
  await push(followUpBranch, base, missing, null);
  return {
    state: "restore_opened",
    pullRequest: await context.forge.createPullRequest({
      headBranch: followUpBranch,
      baseBranch: plan.baseBranch,
      title: TITLE,
      body: restorePullRequestBody(plan.planId, "follow_up", carry),
    }),
  };
}
