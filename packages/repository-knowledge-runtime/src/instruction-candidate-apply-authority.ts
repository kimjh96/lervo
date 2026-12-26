import { execFile } from "node:child_process";
import { promisify } from "node:util";

import {
  knowledgeOutputCommitGrant,
  readConvergenceOwnerFence,
} from "./convergence-owner-fence.js";
import { readConvergenceOwnerHost } from "./convergence-owner-host.js";
import { commitKnowledgePaths } from "./knowledge-effect-commit.js";

const execute = promisify(execFile);

/** Why no rule applies here while the file that names the owner host is there and does not read. */
export const CONVERGENCE_OWNER_HOST_INVALID = "convergence_owner_host_invalid";

/**
 * Who may apply a stored owner-rule candidate (ADR-0467, ADR-0561). A host without Hub coordination
 * applies as a single host does. A Hub-coordinated host applies only while its ADR-0466 fence
 * grants ownership. Either commits the rule as `Lervo Knowledge` (ADR-0610), so publication and
 * the replica carry it to every host and no rule stays uncommitted in the owner's checkout.
 */
export type InstructionCandidateApplyAuthority =
  | { status: "single_host" }
  | { status: "owner"; hostHash: string | null }
  | { status: "owner_elsewhere"; reason: string; holderLabel: string | null };

export async function instructionCandidateApplyAuthority(
  repositoryRoot: string,
): Promise<InstructionCandidateApplyAuthority> {
  let host: Awaited<ReturnType<typeof readConvergenceOwnerHost>>;
  try {
    host = await readConvergenceOwnerHost(repositoryRoot);
  } catch {
    return {
      status: "owner_elsewhere",
      reason: CONVERGENCE_OWNER_HOST_INVALID,
      holderLabel: null,
    };
  }
  if (host === null || host.config.coordination.mode !== "hub") return { status: "single_host" };
  const grant = await knowledgeOutputCommitGrant(repositoryRoot);
  if (grant.allowed) return { status: "owner", hostHash: grant.hostHash };
  const fence = await readConvergenceOwnerFence(repositoryRoot);
  return {
    status: "owner_elsewhere",
    reason: grant.reason,
    holderLabel: fence?.verdict.holder?.label ?? null,
  };
}

/** The commit subjects of owner-rule changes; ADR-0549 notices classify them. */
export const OWNER_RULE_COMMIT_SUBJECT = "docs: apply an owner rule";
export const OWNER_RULE_RETIRE_COMMIT_SUBJECT = "docs: retire an owner rule";

/** Commits exactly the given owner-rule paths as `Lervo Knowledge` with the owner trailer. */
async function commitOwnerRulePaths(input: {
  repositoryRoot: string;
  paths: readonly string[];
  subject: string;
  trailers: readonly string[];
}): Promise<string | null> {
  const result = await commitKnowledgePaths({
    repositoryRoot: input.repositoryRoot,
    paths: input.paths,
    subject: input.subject,
    trailers: [...input.trailers],
  });
  return result.status === "committed" ? result.after : null;
}

const ruleIdOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1, -".md".length);

/**
 * Commits the applied rule file and the deletion of any generated rule it replaced. The commit is
 * the undo point: reverting it restores the replaced rule (ADR-0561). Each replaced rule is named
 * in a `Lervo-Replaced-Rule` trailer, and each rule the classifier listed but the new rule did not
 * name, which stays, in a `Lervo-Held-Replacement` trailer that the learned notice shows (#830).
 */
export function commitAppliedInstructionCandidate(input: {
  repositoryRoot: string;
  targetPath: string;
  replacedPaths?: readonly string[];
  heldPaths?: readonly string[];
  candidateId: string;
}): Promise<string | null> {
  return commitOwnerRulePaths({
    repositoryRoot: input.repositoryRoot,
    paths: [input.targetPath, ...(input.replacedPaths ?? [])],
    subject: OWNER_RULE_COMMIT_SUBJECT,
    trailers: [
      `Lervo-Instruction-Candidate: ${input.candidateId}`,
      ...(input.replacedPaths ?? []).map((path) => `Lervo-Replaced-Rule: ${ruleIdOf(path)}`),
      ...(input.heldPaths ?? []).map((path) => `Lervo-Held-Replacement: ${ruleIdOf(path)}`),
    ],
  });
}

/**
 * Restores each of `paths` that the working tree lacks but `HEAD` holds: a generated rule an apply
 * from before issue #830 deleted without naming it, and left uncommitted. Answers what it restored.
 */
export async function restoreUncommittedRuleDeletions(
  repositoryRoot: string,
  paths: readonly string[],
): Promise<string[]> {
  const restored: string[] = [];
  const git = (args: string[]) => execute("git", ["-C", repositoryRoot, ...args]);
  for (const path of paths) {
    const absent = await git(["ls-files", "--deleted", "--", path]).then(
      ({ stdout }) => stdout.trim() !== "",
      () => false,
    );
    if (!absent) continue;
    await git(["checkout", "HEAD", "--", path]);
    restored.push(path);
  }
  return restored;
}

/** Commits the deletion of one retired generated rule, the undo of an applied rule. */
export function commitRetiredInstruction(input: {
  repositoryRoot: string;
  path: string;
  ruleId: string;
}): Promise<string | null> {
  return commitOwnerRulePaths({
    repositoryRoot: input.repositoryRoot,
    paths: [input.path],
    subject: OWNER_RULE_RETIRE_COMMIT_SUBJECT,
    trailers: [`Lervo-Instruction-Rule: ${input.ruleId}`],
  });
}

/**
 * Whether the applied rule file is tracked and identical to HEAD, and every replaced rule is
 * deleted in HEAD, so an earlier apply already committed it. A retry then settles the candidate
 * without a second commit.
 */
export async function appliedInstructionCandidateCommitted(input: {
  repositoryRoot: string;
  targetPath: string;
  replacedPaths?: readonly string[];
}): Promise<boolean> {
  try {
    const git = async (args: string[]) =>
      (await execute("git", ["-C", input.repositoryRoot, ...args], { maxBuffer: 1024 * 1024 }))
        .stdout;
    if ((await git(["ls-files", "--", input.targetPath])).trim() === "") return false;
    return (
      (
        await git(["status", "--porcelain", "--", input.targetPath, ...(input.replacedPaths ?? [])])
      ).trim() === ""
    );
  } catch {
    return false;
  }
}
