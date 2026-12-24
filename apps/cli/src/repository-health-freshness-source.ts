import { relative } from "node:path";

import { knowledgeStoreViewInspection } from "@lervo/repository-knowledge-runtime";

import { observeRepositoryHead } from "./workstream-repository-head.js";

/** Where health reads the freshness state, and the commit it judges that state by. */
export interface HealthFreshnessSource {
  /** The root whose `.lervo/state` the freshness stage writes. */
  root: string;
  /** `root` relative to its checkout, empty for the checkout itself; it holds no host path. */
  directory: string;
  /** HEAD of `root`, the commit a current evaluation ran at; null when Git cannot read it. */
  head: string | null;
  /** The view was not synced to its checkout's HEAD, so its evaluation is of an older revision. */
  viewBehind: boolean;
}

/**
 * Under store authority the freshness stage runs in the knowledge store view, so its state is read
 * there and judged by the view's HEAD; the checkout's own copies stopped at the move to the store.
 * The view's HEAD is a commit the store builds on the checkout's HEAD at the last sync, so a view
 * whose HEAD has another parent than the checkout's HEAD now is behind (`pli_c55b8f9a`).
 */
export async function observeHealthFreshnessSource(
  root: string,
  now: Date,
): Promise<HealthFreshnessSource> {
  const { checkoutRoot, stateRoot } = await knowledgeStoreViewInspection(root);
  if (stateRoot === root) {
    const head = await observeRepositoryHead(root, now);
    return { root, directory: "", head: head?.commit ?? null, viewBehind: false };
  }
  const [head, synced, checkout] = await Promise.all([
    observeRepositoryHead(stateRoot, now),
    observeRepositoryHead(stateRoot, now, "HEAD^"),
    observeRepositoryHead(checkoutRoot, now),
  ]);
  return {
    root: stateRoot,
    directory: relative(checkoutRoot, stateRoot),
    head: head?.commit ?? null,
    // A commit Git cannot read proves nothing current, so it counts as behind.
    viewBehind: synced === null || checkout === null || synced.commit !== checkout.commit,
  };
}
