// Where a checkout's convergence view lives and how any process recognizes one (ADR-0687,
// knowledge-store.md "Convergence under store authority"). The view is a linked worktree under the
// checkout's own Lervo state, so it is ignored by the checkout, shares the checkout's coordination
// home, and leaves with the checkout. A root inside a registered view, including a canonical
// worker or integrator workspace under the view's state, is a view root.
import { readFile, realpath } from "node:fs/promises";
import { join, sep } from "node:path";

import { sha256 } from "@lervo/repository-knowledge";

/** The view's directory, relative to the checkout it serves. */
export const KNOWLEDGE_STORE_VIEW_DIRECTORY = ".lervo/state/knowledge/store-view";
const TREE = "tree";
const REGISTRATION = "view.json";

export interface KnowledgeStoreViewRegistration {
  schemaVersion: 1;
  /** The checkout's real path, which names the view's ref. */
  checkoutRoot: string;
  /** The view's real path. */
  viewRoot: string;
  /** The base commit the view was last moved to, and the digest of what built it. */
  baseCommit: string | null;
  baseDigest: string | null;
}

export interface KnowledgeStoreViewLocation {
  checkoutRoot: string;
  viewRoot: string;
  registrationPath: string;
  /** The view's own integration ref; the checkout's integration ref is never written. */
  integrationRef: string;
}

/** Where the view of `checkoutRoot` lives; `checkoutRoot` is a real path. */
export function knowledgeStoreViewLocation(checkoutRoot: string): KnowledgeStoreViewLocation {
  const directory = join(checkoutRoot, KNOWLEDGE_STORE_VIEW_DIRECTORY);
  return {
    checkoutRoot,
    viewRoot: join(directory, TREE),
    registrationPath: join(directory, REGISTRATION),
    integrationRef: `refs/heads/lervo/knowledge-store-view/${sha256(checkoutRoot).slice(7, 23)}`,
  };
}

export async function readKnowledgeStoreViewRegistration(
  location: KnowledgeStoreViewLocation,
): Promise<KnowledgeStoreViewRegistration | null> {
  try {
    const value = JSON.parse(
      await readFile(location.registrationPath, "utf8"),
    ) as KnowledgeStoreViewRegistration;
    return value.schemaVersion === 1 &&
      value.checkoutRoot === location.checkoutRoot &&
      value.viewRoot === location.viewRoot
      ? value
      : null;
  } catch {
    return null;
  }
}

/**
 * The view `root` lies in, or `null` for any other root. A root counts only when the view it names
 * is registered by the checkout that holds it, so a directory that merely has the same name is not
 * a view.
 */
export async function knowledgeStoreViewOf(
  root: string,
): Promise<KnowledgeStoreViewLocation | null> {
  const real = await realpath(root).catch(() => null);
  if (real === null) return null;
  const marker = `${sep}${KNOWLEDGE_STORE_VIEW_DIRECTORY.split("/").join(sep)}${sep}${TREE}`;
  const index = real.indexOf(marker);
  if (index < 0) return null;
  const end = index + marker.length;
  if (end !== real.length && real[end] !== sep) return null;
  const location = knowledgeStoreViewLocation(real.slice(0, index));
  return (await readKnowledgeStoreViewRegistration(location)) === null ? null : location;
}

export class KnowledgeStoreViewRootError extends Error {
  readonly code = "knowledge_store_view_root";

  constructor(readonly writer: string) {
    super(
      `${writer} does not run in a knowledge store convergence view; only convergence runs there, and harvest stores its results.`,
    );
    this.name = "KnowledgeStoreViewRootError";
  }
}

/** Refuses a store or repository writer other than convergence inside a view. */
export async function assertNotKnowledgeStoreView(root: string, writer: string): Promise<void> {
  if ((await knowledgeStoreViewOf(root)) !== null) throw new KnowledgeStoreViewRootError(writer);
}
