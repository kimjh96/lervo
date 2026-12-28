// `lervo work approved` (pli_ecc4bea1): whether a commit is approved, as the work records say. It
// changes nothing and reads no caller, so a program Lervo runs apart from a session can ask it too.
import { messageText } from "@lervo/message-catalog";
import { openProjectStorage } from "@lervo/project-storage";
import {
  type CommitApproval,
  commitApproval,
  type CommitVerdict,
  partyName,
} from "@lervo/repository-knowledge";
import { readWorkLedger } from "@lervo/repository-knowledge-runtime";

import { CommandFailure } from "./command-error-output.js";
import { answerJson } from "./work-command-text.js";
import { commitNamed } from "./work-commits.js";
import { COMMIT_ID } from "./work-default-branch.js";

/** The commit the records are asked about: a full ID as it is, or the one Git says a name means. */
async function askedCommit(root: string, named: string): Promise<string> {
  if (COMMIT_ID.test(named)) return named;
  const commit = await commitNamed(root, named);
  if (commit === null)
    throw new CommandFailure(
      "work_commit_unknown",
      messageText("workApproved.commitUnknown", { commit: named }),
    );
  return commit;
}

function approvedText(commit: string, approval: CommitApproval): string {
  const { approved, makers, works, approvals, problems } = approval;
  const answer = approved ? "yes" : problems.length > 0 ? "problem" : "none";
  const line = (kind: "approval" | "problem", { by, itemId, commit: on, at }: CommitVerdict) =>
    messageText("workApproved.verdict", {
      kind,
      reviewer: partyName(by),
      itemId,
      named: on === null ? "no" : "yes",
      commit: on ?? "",
      at,
    });
  return [
    messageText("workApproved.answer", { answer, commit }),
    ...approvals.map((verdict) => line("approval", verdict)),
    ...problems.map((verdict) => line("problem", verdict)),
    messageText("workApproved.makers", {
      known: makers === null ? "no" : "yes",
      makers: makers?.join(", ") ?? "",
    }),
    ...(works.length === 0 ? [messageText("workApproved.noWork")] : []),
  ]
    .map((text) => `${text}\n`)
    .join("");
}

/** The answer on the commit `named`; `warnings` is null for a text caller. */
export async function answerApproved(
  root: string,
  named: string,
  warnings: readonly string[] | null,
): Promise<string> {
  const commit = await askedCommit(root, named);
  const storage = await openProjectStorage(root);
  try {
    const approval = commitApproval(readWorkLedger(storage), commit);
    return warnings === null
      ? approvedText(commit, approval)
      : answerJson({ commit, ...approval }, warnings);
  } finally {
    await storage.close();
  }
}
