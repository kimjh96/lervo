// Practice writes and commits a skill in the checkout only while the repository holds its knowledge.
// Off the base branch, or on the owner's own commits there, that write waits (ADR-0610, ADR-0704);
// a skill the knowledge store holds is written there and never waits for a branch.
import { checkoutBaseHold } from "./checkout-base-branch.js";
import { knowledgeHeldAsFiles, readKnowledgeOwnerWriteRoute } from "./knowledge-write-route.js";

/** The practice waits a checkout away from a clean base branch records. */
export const PRACTICE_BASE_WAITS: ReadonlySet<string> = new Set([
  "repository_not_on_base",
  "repository_base_has_other_commits",
]);

/** Throws the practice wait of a checkout that takes no Lervo commit now. */
export async function assertPracticeCheckoutBase(root: string): Promise<void> {
  const hold = await checkoutBaseHold(root);
  if (hold !== null) throw new Error(`repository_${hold}`);
}

/** The same wait before a model call whose result could only be written to the checkout. */
export async function assertPracticeEffectBase(root: string): Promise<void> {
  if (knowledgeHeldAsFiles(await readKnowledgeOwnerWriteRoute(root)))
    await assertPracticeCheckoutBase(root);
}
