import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";

import { contentHash, readEntry } from "./filesystem.js";
import { lervoRelativePaths, rootGitignorePath } from "./layout.js";
import {
  type InitApplyResult,
  type InitOperation,
  type InitPlan,
  LervoProjectError,
} from "./types.js";

/** What a failed start says about paths of its own that it could not remove. */
const pathsLeftMessage = (paths: readonly string[]): string =>
  `Lervo could not take back ${paths.join(", ")}. Remove what is left, then run lervo init again.`;

/** Names the tree this run builds beside `.lervo` before it publishes it. */
const STAGING_PREFIX = `${lervoRelativePaths.root}.init-`;

function resolveManagedPath(root: string, path: string): string {
  const lervoRoot = resolve(root, lervoRelativePaths.root);
  const target = resolve(root, path);
  const fromLervoRoot = relative(lervoRoot, target);
  if (fromLervoRoot === "" || (!fromLervoRoot.startsWith(`..${sep}`) && fromLervoRoot !== "..")) {
    return target;
  }
  if (path === rootGitignorePath) return target;
  throw new LervoProjectError(
    "unsafe_path",
    `The path is not managed by the initialization plan: ${path}`,
  );
}

const createdSincePlan = (path: string, cause?: unknown): LervoProjectError =>
  new LervoProjectError(
    "plan_stale",
    `${path} was created after the plan was generated. Run the dry run again.`,
    { cause },
  );

async function preflightOperation(root: string, operation: InitOperation): Promise<void> {
  const entry = await readEntry(resolveManagedPath(root, operation.path));
  if (operation.action === "create") {
    if (entry.kind !== "missing") throw createdSincePlan(operation.path);
    return;
  }
  if (operation.action === "conflict") {
    throw new LervoProjectError("init_conflict", operation.reason);
  }
  if (operation.kind === "directory") {
    if (entry.kind !== "directory") {
      throw new LervoProjectError(
        "plan_stale",
        `${operation.path} changed after the plan was generated.`,
      );
    }
    return;
  }
  if (entry.kind !== "file" || contentHash(entry.content) !== operation.expectedContentHash) {
    throw new LervoProjectError(
      "plan_stale",
      `${operation.path} changed after the plan was generated.`,
    );
  }
}

type CreateOperation = InitOperation & { action: "create" };

const isCreate = (operation: InitOperation): operation is CreateOperation =>
  operation.action === "create";

function collectResult(
  plan: InitPlan,
  created: readonly CreateOperation[],
): Omit<InitApplyResult, "projectManifest"> {
  const paths = created.map((operation) => operation.path);
  return {
    created: paths,
    unchanged: plan.operations
      .map((operation) => operation.path)
      .filter((path) => !paths.includes(path)),
  };
}

const errorCode = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code;

/** Whether a write failed because something already stood at its path. */
const isTaken = (error: unknown): boolean =>
  ["EEXIST", "ENOTEMPTY", "ENOTDIR"].includes(errorCode(error) ?? "");

async function writeNew(path: string, operation: CreateOperation): Promise<void> {
  if (operation.kind === "directory") await mkdir(path);
  else await writeFile(path, operation.content, { encoding: "utf8", flag: "wx" });
}

/**
 * Creates one planned path in the project; false when a root `.gitignore` file came since the plan.
 * A plan keeps any `.gitignore` file it finds, so that one is kept too: another start may have
 * written it, and that start may already rely on the `.lervo` this run published.
 */
async function createPath(root: string, operation: CreateOperation): Promise<boolean> {
  const path = resolveManagedPath(root, operation.path);
  try {
    await writeNew(path, operation);
    return true;
  } catch (error) {
    if (!isTaken(error)) throw error;
    if (operation.path === rootGitignorePath && (await readEntry(path)).kind === "file")
      return false;
    throw createdSincePlan(operation.path, error);
  }
}

/** Whether nothing of this run is left at a path it could not remove: gone, or others fill it. */
const isNoLongerOwn = (error: unknown): boolean =>
  ["ENOENT", "ENOTEMPTY"].includes(errorCode(error) ?? "");

/** Removes one path this run created. A file with other bytes is not its own. */
async function removeOwn(root: string, operation: CreateOperation): Promise<void> {
  const path = resolveManagedPath(root, operation.path);
  if (operation.kind === "directory") return rmdir(path);
  const entry = await readEntry(path);
  if (entry.kind === "file" && entry.content === operation.content) await unlink(path);
}

/** Removes what this run created, and names each path that stays because its removal failed. */
async function takeBack(root: string, created: readonly CreateOperation[]): Promise<string[]> {
  const left: string[] = [];
  for (const operation of created.toReversed()) {
    try {
      await removeOwn(root, operation);
    } catch (error) {
      if (!isNoLongerOwn(error))
        left.push(`${operation.path} (${errorCode(error) ?? String(error)})`);
    }
  }
  return left;
}

/** The failure that ended the run, which also names the paths it could not take back. */
function withPathsLeft(error: unknown, left: readonly string[]): unknown {
  if (left.length === 0) return error;
  const reason = error instanceof Error ? error.message : String(error);
  const message = `${reason} ${pathsLeftMessage(left)}`;
  return error instanceof LervoProjectError
    ? new LervoProjectError(error.code, message, { cause: error })
    : Object.assign(new Error(message, { cause: error }), { code: errorCode(error) });
}

/** Creates the paths one by one, and takes back the ones it created when one fails. */
async function createEach(
  root: string,
  operations: readonly CreateOperation[],
  already: readonly CreateOperation[] = [],
): Promise<CreateOperation[]> {
  const created = [...already];
  try {
    for (const operation of operations)
      if (await createPath(root, operation)) created.push(operation);
    return created;
  } catch (error) {
    throw withPathsLeft(error, await takeBack(root, created));
  }
}

/**
 * Publishes a new `.lervo` whole, by one rename. The rename fails when another start published first,
 * and then only the staging tree is this run's to remove.
 */
async function publishFreshTree(root: string, tree: readonly CreateOperation[]): Promise<void> {
  const staging = resolve(root, `${STAGING_PREFIX}${randomUUID()}`);
  try {
    for (const operation of tree)
      await writeNew(
        resolve(staging, relative(lervoRelativePaths.root, operation.path)),
        operation,
      );
    await rename(staging, resolveManagedPath(root, lervoRelativePaths.root)).catch(
      (error: unknown) => {
        throw isTaken(error) ? createdSincePlan(lervoRelativePaths.root, error) : error;
      },
    );
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

async function applyFreshTree(root: string, creates: readonly CreateOperation[]) {
  const tree = creates.filter((operation) => operation.path !== rootGitignorePath);
  await publishFreshTree(root, tree);
  return createEach(
    root,
    creates.filter((operation) => operation.path === rootGitignorePath),
    tree,
  );
}

export async function applyInitPlan(plan: InitPlan): Promise<InitApplyResult> {
  if (plan.schemaVersion !== 1) {
    throw new LervoProjectError(
      "contract_invalid",
      "The initialization plan version is unsupported.",
    );
  }
  if (plan.status === "blocked" || plan.projectManifest === null) {
    const conflicts = plan.operations
      .filter(
        (operation): operation is Extract<InitOperation, { action: "conflict" }> =>
          operation.action === "conflict",
      )
      .map((operation) => operation.reason);
    throw new LervoProjectError(
      "init_conflict",
      conflicts.length > 0 ? conflicts.join("\n") : "The initialization plan cannot be applied.",
    );
  }

  for (const operation of plan.operations) await preflightOperation(plan.root, operation);

  const rootOperation = plan.operations.find(
    (operation) => operation.path === lervoRelativePaths.root,
  );
  const creates = plan.operations.filter(isCreate);
  const created =
    rootOperation?.action === "create"
      ? await applyFreshTree(plan.root, creates)
      : await createEach(plan.root, creates);

  return { projectManifest: plan.projectManifest, ...collectResult(plan, created) };
}
