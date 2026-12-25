// The restore pull requests of a knowledge store migration (migration.md "Rollback"). The restore
// pull request reverts a merged cleanup and writes back what the store changed since apply. The
// store keeps the authority until the repository holds all of it, so owner rules can still be
// stated in the store meanwhile: each run compares the state the store expects with what the open
// restore branch, or after it merged the base branch, holds. An open branch gets one more commit,
// never a rewrite, so a commit someone else pushed to it stays; after the merge, a follow-up pull
// request carries the rest. Only a base branch that holds everything lets restore record the move
// back.
import type { KnowledgeStoreMigrationPlan } from "@lervo/repository-knowledge";

import { knowledgeRestoreBranch } from "./knowledge-store-migration-cleanup-pull.js";
import {
  remoteOf,
  type KnowledgeStoreMigrationContext,
} from "./knowledge-store-migration-context.js";
import type { KnowledgeStoreMigrationPullRequest } from "./knowledge-store-migration-forge.js";
import {
  fetchRemoteRevision,
  pushCleanupBranch,
  readBlobs,
  treeEntries,
  type KnowledgeCleanupChanges,
} from "./knowledge-store-migration-git.js";
import type { KnowledgeStoreMigrationBackupFile } from "./knowledge-store-migration-records.js";
import type {
  KnowledgeRestoreCarry,
  KnowledgeRestoreFile,
} from "./knowledge-store-migration-restore-carry.js";
import { KNOWLEDGE_POLICY_PATH, policyReturnedAt } from "./knowledge-store-policy-authority.js";

type BackupFile = KnowledgeStoreMigrationBackupFile & { bytes: Uint8Array };
type Changes = KnowledgeCleanupChanges & {
  write: ReadonlyMap<string, { bytes: Uint8Array; mode: string }>;
};

const TITLE = "chore: restore Lervo knowledge to the repository";

/**
 * What the restore pull request writes: the base branch's backed-up files after a merged cleanup,
 * then what the store changed since apply over them.
 */
export function restoreChanges(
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
  options: { returnsPolicy: boolean; keptLaterChanges?: readonly string[] },
): string {
  const { returnsPolicy, keptLaterChanges = [] } = options;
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
    ...(returnsPolicy
      ? [
          "",
          `It sets \`knowledge.authority\` back to \`repository\` in \`${KNOWLEDGE_POLICY_PATH}\`.`,
        ]
      : []),
    ...(keptLaterChanges.length === 0
      ? []
      : [
          "",
          "These files changed after the cleanup where the cleanup had changed them. They keep their later text, so a link the cleanup rewrote may remain as `lervo:<kind>/<item-id>`:",
          "",
          ...keptLaterChanges.map((path) => `- \`${path}\``),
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
    "The bytes come from the Lervo store, which holds this repository's knowledge until the restore is recorded. To change one, change it in the store, such as with `lervo knowledge rules`, rather than on this branch; the next restore run adds a commit with the store's state.",
    ...(kind === "follow_up"
      ? [
          "",
          "Closing this pull request declines it: restore then stops and reports it until the pull request is reopened or the base branch matches the store.",
        ]
      : [
          "",
          "Closing this pull request does not decline the restore: running restore again opens a new one from the base branch.",
        ]),
    "",
    `The store authority stays \`store\` until this merges; then \`lervo knowledge store restore --plan ${planId}\` records the restore and returns the repository to \`repository\` authority.`,
  ].join("\n");
}

/**
 * What `revision` lacks of the expected state: files to write with other or missing bytes, paths
 * that hold a file where none is expected, and a policy that no longer names the store.
 */
async function missingAt(
  root: string,
  revision: string,
  expected: ReadonlyMap<string, KnowledgeRestoreFile | null>,
): Promise<Changes> {
  const [items, policy] = await Promise.all([
    missingItemsAt(root, revision, expected),
    policyReturnedAt(root, revision),
  ]);
  return policy === null
    ? items
    : { ...items, write: new Map([...items.write, [KNOWLEDGE_POLICY_PATH, policy]]) };
}

async function missingItemsAt(
  root: string,
  revision: string,
  expected: ReadonlyMap<string, KnowledgeRestoreFile | null>,
): Promise<Changes> {
  const paths = [...expected.keys()];
  if (paths.length === 0) return { write: new Map(), remove: [] };
  const entries = new Map(
    (await treeEntries(root, revision, paths))
      .filter((entry) => expected.has(entry.path))
      .map((entry) => [entry.path, entry]),
  );
  const blobs = await readBlobs(
    root,
    [...entries.values()].map((entry) => entry.blob),
  );
  const write = new Map<string, KnowledgeRestoreFile>();
  const remove: string[] = [];
  for (const [path, file] of expected) {
    const entry = entries.get(path);
    if (file === null) {
      if (entry !== undefined) remove.push(path);
      continue;
    }
    const held = entry === undefined ? undefined : blobs.get(entry.blob);
    if (held === undefined || entry!.mode !== file.mode || !held.equals(file.bytes))
      write.set(path, file);
  }
  return { write, remove: remove.sort() };
}

function empty(changes: Changes): boolean {
  return changes.write.size === 0 && changes.remove.length === 0;
}

export interface KnowledgeRestorePullRequestsInput {
  context: KnowledgeStoreMigrationContext;
  plan: KnowledgeStoreMigrationPlan;
  cycle: number;
  carry: KnowledgeRestoreCarry;
  /** The merged cleanup's merge commit to revert, or null while the cleanup never merged. */
  revert: string | null;
  backedUpFiles: () => Promise<BackupFile[]>;
  /** Closes an open cleanup before the restore branch is first pushed; `false` if it merged. */
  beforeFirstPush: () => Promise<boolean>;
}

export type KnowledgeRestorePullRequestsState =
  | "base_holds_carry"
  /** The cleanup merged before it could be closed, so its revert belongs in the restore. */
  | "cleanup_merged"
  | {
      /** `restore_declined`: someone closed the follow-up pull request without merging it. */
      state: "restore_opened" | "restore_pending" | "restore_declined";
      pullRequest: KnowledgeStoreMigrationPullRequest;
    };

/**
 * Opens, extends, or follows up the restore pull request until the base branch holds the state
 * the store expects; `base_holds_carry` once it does.
 */
export async function advanceKnowledgeRestorePullRequests(
  input: KnowledgeRestorePullRequestsInput,
): Promise<KnowledgeRestorePullRequestsState> {
  const { context, plan, carry } = input;
  const root = context.repositoryRoot;
  const remote = remoteOf(context);
  const branch = knowledgeRestoreBranch(plan.planId, input.cycle);
  const push = (target: string, revision: string, changes: Changes, extra?: object) =>
    pushCleanupBranch({
      repositoryRoot: root,
      remote,
      baseRevision: revision,
      branch: target,
      message: [
        TITLE,
        "",
        `Restores the files plan ${plan.planId} moved to the Lervo store, byte for byte,`,
        "and writes back each owner rule and learned skill the store changed since the move,",
        "with the lifecycle the store delivers each rule under.",
      ].join("\n"),
      changes,
      ...extra,
    });
  // An open branch gets one commit with what it lacks on top of its head, pushed only while the
  // head is still the one compared, so nothing anyone pushed to it is lost.
  const extend = async (target: string) => {
    const head = await fetchRemoteRevision(root, remote, target);
    const missing = await missingAt(root, head, carry.expected);
    if (!empty(missing)) await push(target, head, missing, { lease: head });
  };
  const restore = await context.forge.pullRequest(branch);
  if (restore?.state === "open") {
    await extend(branch);
    return { state: "restore_pending", pullRequest: restore };
  }
  if (restore?.state !== "merged") {
    if (!(await input.beforeFirstPush())) return "cleanup_merged";
    const base = await fetchRemoteRevision(root, remote, plan.baseBranch);
    const changes = restoreChanges(
      input.revert === null ? null : await input.backedUpFiles(),
      carry,
    );
    // A revert takes the policy back itself, from the text it leaves.
    const policy = input.revert === null ? await policyReturnedAt(root, base) : null;
    if (policy !== null)
      changes.write = new Map([...changes.write, [KNOWLEDGE_POLICY_PATH, policy]]);
    let pushed = await push(
      branch,
      base,
      changes,
      input.revert === null ? {} : { revert: input.revert },
    );
    if (pushed.commit === null) {
      // The base already holds every file, as after someone reverted the cleanup by hand.
      const missing = await missingAt(root, base, carry.expected);
      if (empty(missing)) return "base_holds_carry";
      pushed = await push(branch, base, missing);
    }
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
          { returnsPolicy: policy !== null, keptLaterChanges: pushed.keptLaterChanges },
        ),
      }),
    };
  }
  // The restore merged. What the base branch still lacks goes in a follow-up built from it, which
  // no longer needs the revert or the backup.
  const followUpBranch = `${branch}-carry`;
  const followUp = await context.forge.pullRequest(followUpBranch);
  const base = await fetchRemoteRevision(root, remote, plan.baseBranch);
  const missing = await missingAt(root, base, carry.expected);
  if (empty(missing)) {
    if (followUp?.state === "open")
      await context.forge.closePullRequest(
        followUp.number,
        `The base branch now holds everything this pull request carried (plan ${plan.planId}).`,
      );
    return "base_holds_carry";
  }
  if (followUp?.state === "open") {
    await extend(followUpBranch);
    return { state: "restore_pending", pullRequest: followUp };
  }
  // A follow-up closed unmerged is the reviewer's no; restore never opens another over it.
  if (followUp?.state === "closed") return { state: "restore_declined", pullRequest: followUp };
  await push(followUpBranch, base, missing);
  return {
    state: "restore_opened",
    pullRequest: await context.forge.createPullRequest({
      headBranch: followUpBranch,
      baseBranch: plan.baseBranch,
      title: TITLE,
      body: restorePullRequestBody(plan.planId, "follow_up", carry, {
        returnsPolicy: missing.write.has(KNOWLEDGE_POLICY_PATH),
      }),
    }),
  };
}
