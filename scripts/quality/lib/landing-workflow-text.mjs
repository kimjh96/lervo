// A head whose merge needs workflow text that is on no branch yet (ADR-1193): `main` and the head both
// changed the same workflow file. GitHub lets the token of the landing step take over such text from
// a branch, but not write it. So the requester's `land` makes the same merge with its own login on a
// branch of its own, which stays until the head is on `main` or has left the queue.
import { LEFT_FOR_WORKFLOW_TEXT } from "./landing-notices.mjs";
import { parseRequest } from "./landing-queue.mjs";

const TEXT_BRANCH_PREFIX = "landing-text/";

/** The branch that holds the merged workflow text of pull request `number`. */
export const textBranch = (number) => `${TEXT_BRANCH_PREFIX}${number}`;

/** Whether `status` took its head out of the queue because the step may not write the merged text. */
export const awaitsText = (status) =>
  (status?.description ?? "").startsWith(`${LEFT_FOR_WORKFLOW_TEXT}:`);

/** The request that such a refusal ended, or null when its requester had withdrawn it before. */
export async function requestBeforeText({ github, head }) {
  for await (const status of github.landingStatuses(head))
    if (!awaitsText(status)) return parseRequest(status);
  return null;
}

/** Merges `head` into `main` as it is now, on the text branch of `number`; true when that worked. */
export async function writeText({ github, number, head }) {
  const branch = textBranch(number);
  // An earlier one may stand on an older `main`.
  await github.deleteBranch(branch);
  await github.createBranch(branch, await github.mainHead());
  const message = `Merge the head of pull request #${number} for its workflow text`;
  const { outcome } = await github.join(branch, head, message);
  // `contained`: another `land` of the same head wrote it first.
  if (outcome === "joined" || outcome === "contained") return true;
  await github.deleteBranch(branch);
  return false;
}
