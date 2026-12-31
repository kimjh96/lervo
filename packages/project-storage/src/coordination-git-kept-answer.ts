// Git's answer about a checkout, kept beside the checkout's own Git files so that the next process
// need not ask again. A command is one short process, and each asked Git twice for answers that had
// not changed (pli_7af6c246).
import { lstat } from "node:fs/promises";
import { resolve } from "node:path";

import { removeAbandonedStagedFiles, replaceFile } from "@lervo/filesystem-durability";

import { ownedText, type CheckoutInputs } from "./coordination-git-checkout-inputs.js";
import { COORDINATION_HOME_DIRECTORY } from "./coordination-marker.js";

/**
 * The file in a checkout's Git directory. A linked worktree has a Git directory of its own, which
 * Git removes with the worktree, so an answer never outlives its checkout.
 */
const KEPT_ANSWER_FILE = "lervo-git-answer.json";
/** The form of the file; a file in another form is not read. */
const KEPT_ANSWER_VERSION = 1;

/**
 * `inputs` is the key of the files Git's answer depended on. The file says that Git accepted them and
 * named the checkout itself as the top level and the inputs' own directories, so no path of the
 * answer is repeated here.
 */
interface KeptAnswer {
  readonly schemaVersion: typeof KEPT_ANSWER_VERSION;
  readonly inputs: string;
}

/** Whether Git accepted exactly these inputs before; otherwise Git must be asked. */
export async function gitAcceptedBefore(inputs: CheckoutInputs): Promise<boolean> {
  const file = await ownedText(resolve(inputs.gitDirectory, KEPT_ANSWER_FILE), process.getuid?.());
  if (file === null) return false;
  try {
    // Anything but an answer in this form fails a comparison here or throws.
    const kept = JSON.parse(file.text) as KeptAnswer;
    return kept.schemaVersion === KEPT_ANSWER_VERSION && kept.inputs === inputs.key;
  } catch {
    return false;
  }
}

/**
 * Keeps that Git accepted these inputs. Only a repository that already holds Lervo's coordination
 * home gets the file. An answer that cannot be written, as in a read-only sandbox, is not kept: the
 * next process asks Git, which costs time and changes no answer.
 */
export async function keepGitAccepted(inputs: CheckoutInputs): Promise<void> {
  const answer: KeptAnswer = { schemaVersion: KEPT_ANSWER_VERSION, inputs: inputs.key };
  try {
    await lstat(resolve(inputs.commonDirectory, COORDINATION_HOME_DIRECTORY));
    await replaceFile(
      resolve(inputs.gitDirectory, KEPT_ANSWER_FILE),
      `${JSON.stringify(answer)}\n`,
      { syncDirectory: false },
    );
    // A process that ended while it wrote an earlier answer left its staged file here.
    await removeAbandonedStagedFiles(inputs.gitDirectory);
  } catch {
    // No home, or no permission: Git stays the one that answers.
  }
}
