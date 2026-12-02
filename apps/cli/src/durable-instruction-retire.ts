import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";

import { openProjectStorage } from "@lervo/project-storage";
import {
  applyDurableKnowledgeOperations,
  authorizeCurrentRepositoryDocumentLayout,
  GENERATED_DURABLE_INSTRUCTION_DIRECTORY,
  sha256,
  stableId,
  type KnowledgeFileOperation,
} from "@lervo/repository-knowledge";
import {
  checkoutOnBaseBranch,
  commitRetiredInstruction,
  instructionCandidateApplyAuthority,
  noteOwnerRuleWritesLocked,
  withOwnerRuleWatchLock,
  repositoryCommittable,
} from "@lervo/repository-knowledge-runtime";

const RULE_ID = /^rule_[a-f0-9]{24}$/u;
const execute = promisify(execFile);

/** Puts a rule back in the index and the working tree after its deletion failed to commit. */
async function restore(root: string, path: string, content: string): Promise<void> {
  const inHead = await execute("git", ["-C", root, "cat-file", "-e", `HEAD:${path}`]).then(
    () => true,
    () => false,
  );
  if (inHead) {
    await execute("git", ["-C", root, "checkout", "HEAD", "--", path]);
    return;
  }
  // Deleting the folder's last rule can remove the folder too.
  await mkdir(dirname(resolve(root, path)), { recursive: true });
  await writeFile(resolve(root, path), content);
  await execute("git", ["-C", root, "restore", "--staged", "--", path]).catch(() => undefined);
}

/** Whether Git still sees a change at `path`, such as a deletion no commit carries. */
async function uncommitted(root: string, path: string): Promise<boolean> {
  const { stdout } = await execute("git", ["-C", root, "status", "--porcelain", "--", path]);
  return stdout.trim() !== "";
}

export interface RetiredDurableInstruction {
  schemaVersion: 1;
  status: "retired";
  ruleId: string;
  path: string;
  commitHash: string | null;
  /**
   * `committed` names `commitHash`; `outside_git` has nothing to commit; `unknown` means the
   * deletion is committed but not by a commit this call can name: another commit landed at the
   * same moment, or no commit had carried the rule.
   */
  commit: "committed" | "outside_git" | "unknown";
}

/**
 * ADR-0561 undo of an applied owner rule: deletes its Lervo-generated file and commits the deletion
 * as `Lervo Knowledge`, as an apply commits a rule (ADR-0610). Lervo never leaves a rule deleted in
 * a working tree without a commit (issue #834), so it refuses before deleting anything on a host
 * that does not own convergence or a checkout off its base branch, and puts the file back when the
 * commit does not land. Outside Git nothing can be committed, and the file is simply removed. Git
 * history keeps the rule, so stating it again restores it.
 */
export async function retireDurableInstruction(input: {
  repositoryRoot: string;
  ruleId: string;
}): Promise<RetiredDurableInstruction> {
  if (!RULE_ID.test(input.ruleId)) throw new Error("The rule ID is invalid.");
  const path = `${GENERATED_DURABLE_INSTRUCTION_DIRECTORY}/${input.ruleId}.md`;
  let content: string;
  try {
    content = await readFile(resolve(input.repositoryRoot, path), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new Error(`No applied owner rule ${input.ruleId} exists.`, { cause: error });
    throw error;
  }
  const operations: KnowledgeFileOperation[] = [
    {
      path,
      action: "delete",
      ownership: "lervo_generated",
      mediaType: "text/markdown",
      expectedCurrentHash: sha256(content),
      desiredHash: sha256("lervo:absent\n"),
      reason: "owner_rule_retired",
    },
  ];
  const authority = await instructionCandidateApplyAuthority(input.repositoryRoot);
  if (authority.status === "owner_elsewhere")
    throw new Error(
      `This host does not own knowledge convergence (${authority.reason}); retire ${input.ruleId} on the convergence owner${authority.holderLabel === null ? "" : ` (${authority.holderLabel})`}, which commits the deletion.`,
    );
  if (!(await checkoutOnBaseBranch(input.repositoryRoot)).onBase)
    throw new Error(
      `This checkout is not on its base branch; retire ${input.ruleId} from the base branch, where Lervo commits its effects.`,
    );
  const storage = await openProjectStorage(input.repositoryRoot);
  const projectId = storage.manifest.projectId;
  await storage.close();
  await applyDurableKnowledgeOperations({
    repositoryRoot: input.repositoryRoot,
    projectId,
    planId: stableId("kinstructionretire", { ruleId: input.ruleId, hash: sha256(content) }),
    operations,
    documentLayoutPermit: await authorizeCurrentRepositoryDocumentLayout({
      repositoryRoot: input.repositoryRoot,
      operations,
    }),
    receipt: null,
    recordApplied: () => undefined,
  });
  const retired = {
    schemaVersion: 1 as const,
    status: "retired" as const,
    ruleId: input.ruleId,
    path,
  };
  if (!(await repositoryCommittable(input.repositoryRoot)))
    return { ...retired, commitHash: null, commit: "outside_git" };
  // The commit and its note in the watch are one step a concurrent check never splits.
  const commitHash = await withOwnerRuleWatchLock(input.repositoryRoot, async () => {
    const committed = await commitRetiredInstruction({
      repositoryRoot: input.repositoryRoot,
      path,
      ruleId: input.ruleId,
    });
    // A rule no commit had carried yet leaves nothing to commit once deleted.
    if (committed === null && (await uncommitted(input.repositoryRoot, path))) {
      // The deletion did not land in a commit, so the rule goes back rather than stay deleted.
      // The commit may have failed after staging the deletion, as when signing fails, so the
      // index is restored too: from HEAD for a rule HEAD carries, else from the bytes read above.
      await restore(input.repositoryRoot, path, content);
      throw new Error(
        `The retirement of ${input.ruleId} could not be committed; the rule is kept.`,
      );
    }
    await noteOwnerRuleWritesLocked(input.repositoryRoot, [path]);
    return committed;
  });
  return commitHash === null
    ? { ...retired, commitHash: null, commit: "unknown" }
    : { ...retired, commitHash, commit: "committed" };
}
