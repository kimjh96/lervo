// Read-only: which files convergence and freshness readers read. Under store authority both stages
// run in the checkout's view, so their debt, parked sources, verification state, and freshness
// candidates are the view's. A linked worktree runs neither stage and has no view, so it reads its
// main checkout's; a checkout without a registered view, or under repository authority, reads
// itself.
import { execFile } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

import { resolveProjectPaths } from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";

import {
  knowledgeStoreViewLocation,
  knowledgeStoreViewOf,
  readKnowledgeStoreViewRegistration,
  type KnowledgeStoreViewLocation,
} from "./knowledge-store-view-location.js";
import { readKnowledgeOwnerWriteRoute } from "./knowledge-write-route.js";

const execute = promisify(execFile);

/**
 * The same project place in the main checkout of the linked worktree `checkout`, or `null` for a
 * main checkout or one Git cannot place. A main checkout keeps `.git` as a directory, so the common
 * case spawns no Git.
 */
async function mainCheckoutOf(checkout: string): Promise<string | null> {
  const git = await lstat(resolve(checkout, ".git")).catch(() => null);
  if (git?.isDirectory() === true) return null;
  const output = await execute(
    "git",
    ["-C", checkout, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"],
    { encoding: "utf8", maxBuffer: 16_384 },
  ).catch(() => null);
  const [top, common] = (output?.stdout ?? "").trim().split(/\r?\n/u);
  // A non-bare repository keeps its shared directory at `<main checkout>/.git`.
  if (top === undefined || common === undefined || basename(common) !== ".git") return null;
  const inside = relative(await realpath(top).catch(() => top), checkout);
  if (inside === ".." || inside.startsWith(`..${sep}`)) return null;
  const main = await realpath(resolve(dirname(common), inside)).catch(() => null);
  return main === checkout ? null : main;
}

/**
 * The registered view `checkout` reads: its own, else its main checkout's, else none. A root inside
 * a view, such as a worker workspace there, is where the stages write, so it reads no other view.
 */
async function inspectedViewLocation(checkout: string): Promise<KnowledgeStoreViewLocation | null> {
  const own = knowledgeStoreViewLocation(checkout);
  if ((await readKnowledgeStoreViewRegistration(own)) !== null) return own;
  if ((await knowledgeStoreViewOf(checkout)) !== null) return null;
  const main = await mainCheckoutOf(checkout);
  if (main === null) return null;
  const location = knowledgeStoreViewLocation(main);
  return (await readKnowledgeStoreViewRegistration(location)) === null ? null : location;
}

/**
 * The checkout whose state `root`'s readers read, and the root that holds it: the checkout's view,
 * or its main checkout's for a linked worktree, under store authority; `root` itself otherwise.
 */
export async function knowledgeStoreViewInspection(
  root: string,
): Promise<{ checkoutRoot: string; stateRoot: string }> {
  const itself = { checkoutRoot: root, stateRoot: root };
  const checkout = await realpath(root).catch(() => null);
  if (checkout === null) return itself;
  const location = await inspectedViewLocation(checkout);
  if (location === null) return itself;
  // The route is the view's checkout's: a linked worktree's own event store may never be written.
  const route = await readKnowledgeOwnerWriteRoute(location.checkoutRoot).catch(() => null);
  return route?.route === "store"
    ? { checkoutRoot: location.checkoutRoot, stateRoot: location.viewRoot }
    : itself;
}

/** The root whose `.lervo/state` the stages that run in the view write; `root` otherwise. */
export async function knowledgeStoreViewInspectionRoot(root: string): Promise<string> {
  return (await knowledgeStoreViewInspection(root)).stateRoot;
}

export async function knowledgeStoreViewInspectionStorage(
  storage: ProjectStorage,
): Promise<ProjectStorage> {
  const root = await knowledgeStoreViewInspectionRoot(storage.paths.repositoryRoot);
  return root === storage.paths.repositoryRoot
    ? storage
    : { ...storage, paths: resolveProjectPaths(root) };
}
