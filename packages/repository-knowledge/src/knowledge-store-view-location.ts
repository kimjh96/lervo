// Where a checkout's convergence view lives and how any process recognizes one (ADR-0687,
// knowledge-store.md "Convergence under store authority"). The view is a linked worktree under the
// checkout's own Lervo state, so it is ignored by the checkout, shares the checkout's coordination
// home, and leaves with the checkout. A root inside a registered view, including a canonical
// worker or integrator workspace under the view's state, is a view root.
import { readFile, realpath } from "node:fs/promises";
import { join, sep } from "node:path";

/** The view's directory, relative to the checkout it serves. */
export const KNOWLEDGE_STORE_VIEW_DIRECTORY = ".lervo/state/knowledge/store-view";
const TREE = "tree";
const REGISTRATION = "view.json";

export interface KnowledgeStoreViewRegistration {
  schemaVersion: 1;
  /** The checkout's real path. */
  checkoutRoot: string;
  /** The view's real path. */
  viewRoot: string;
  /** The base commit the view was last moved to, and the digest of what built it. */
  baseCommit: string | null;
  baseDigest: string | null;
  /**
   * The proposal items the base applied, by item ID, with the content hash it read. Harvest writes
   * a proposal only while the store still holds that hash, so it never overwrites a change the
   * view did not start from.
   */
  baseProposals: Record<string, string>;
  /**
   * Bridge records the base rebound (ADR-0912). The view equals its base there, so harvest reads
   * them besides the changed paths; otherwise the store would lack the record's proposal or keep
   * a wrong one.
   */
  reboundRecords: string[];
}

export interface KnowledgeStoreViewLocation {
  checkoutRoot: string;
  viewRoot: string;
  registrationPath: string;
}

/** Where the view of `checkoutRoot` lives; `checkoutRoot` is a real path. */
export function knowledgeStoreViewLocation(checkoutRoot: string): KnowledgeStoreViewLocation {
  const directory = join(checkoutRoot, KNOWLEDGE_STORE_VIEW_DIRECTORY);
  return {
    checkoutRoot,
    viewRoot: join(directory, TREE),
    registrationPath: join(directory, REGISTRATION),
  };
}

/** A registration that is there and cannot be read: what its view is stays unknown (ADR-1117). */
export class KnowledgeStoreViewRegistrationError extends Error {
  readonly code = "knowledge_store_view_registration_unreadable";

  constructor(registrationPath: string, options: ErrorOptions) {
    super(
      `Lervo could not read which view ${registrationPath} registers; the next sync of the view writes it again.`,
      options,
    );
    this.name = "KnowledgeStoreViewRegistrationError";
  }
}

/** `null` when nothing is registered there, or another checkout's view is. */
async function registeredView(
  location: KnowledgeStoreViewLocation,
): Promise<KnowledgeStoreViewRegistration | null> {
  let value: KnowledgeStoreViewRegistration;
  try {
    const read: unknown = JSON.parse(await readFile(location.registrationPath, "utf8"));
    if (typeof (read as { schemaVersion?: unknown } | null)?.schemaVersion !== "number")
      throw new Error("It names no schema version.");
    value = read as KnowledgeStoreViewRegistration;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new KnowledgeStoreViewRegistrationError(location.registrationPath, { cause: error });
  }
  return value.schemaVersion === 1 &&
    value.checkoutRoot === location.checkoutRoot &&
    value.viewRoot === location.viewRoot
    ? {
        ...value,
        baseProposals: value.baseProposals ?? {},
        reboundRecords: value.reboundRecords ?? [],
      }
    : null;
}

/**
 * The registration for a caller outside the view, which finds no view where none is registered. A
 * damaged one counts as none here, because the next sync then registers the view again.
 */
export async function readKnowledgeStoreViewRegistration(
  location: KnowledgeStoreViewLocation,
): Promise<KnowledgeStoreViewRegistration | null> {
  return registeredView(location).catch((error: unknown) => {
    if (error instanceof KnowledgeStoreViewRegistrationError) return null;
    throw error;
  });
}

/**
 * The view `root` lies in, or `null` for any other root. A root counts only when the view it names
 * is registered by the checkout that holds it, so a directory that merely has the same name is not
 * a view. It rejects when the registration cannot be read, because a view taken for an ordinary
 * root would lose its history and its refusals.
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
  return (await registeredView(location)) === null ? null : location;
}

/** The commit Lervo assembled for the view `root` lies in, or `null` for any other root. */
export async function knowledgeStoreViewBaseOf(root: string): Promise<string | null> {
  const location = await knowledgeStoreViewOf(root);
  if (location === null) return null;
  return (await registeredView(location))?.baseCommit ?? null;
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
