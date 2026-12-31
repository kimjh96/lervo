import { rm } from "node:fs/promises";
import { resolve } from "node:path";

import { inOneOrder } from "@lervo/name-order-contract";

import { RepositoryKnowledgeError } from "./types.js";
import {
  readWorkstreamSelectionFile,
  writeWorkstreamSelectionFile,
} from "./workstream-selection-file.js";

/** Local selection only: which workstream each checked-out branch continues. Never canonical. */
export const WORKSTREAM_BRANCH_BINDINGS_PATH = ".lervo/state/workstreams/bindings.json";
const CURRENT_WORKSTREAM_PATH = ".lervo/state/workstreams/current.json";
export const MAXIMUM_WORKSTREAM_BRANCH_BINDINGS = 256;
const WORKSTREAM_ID = /^wks_[a-f0-9]{24}$/u;
// Git ref names: no control characters, spaces, `~^:?*[\`, `..`, or `@{`.
const BRANCH_NAME = /^(?!.*\.\.)(?!.*@\{)[^\s~^:?*[\\\x00-\x1f\x7f]{1,255}$/u;

export interface WorkstreamBranchBindings {
  schemaVersion: 1;
  /** The branch that holds the repository-wide workstream, which Hub replication publishes. */
  defaultBranch: string;
  bindings: Record<string, string>;
}

function validBindings(value: unknown): value is WorkstreamBranchBindings {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<WorkstreamBranchBindings>;
  if (
    candidate.schemaVersion !== 1 ||
    typeof candidate.defaultBranch !== "string" ||
    !BRANCH_NAME.test(candidate.defaultBranch) ||
    typeof candidate.bindings !== "object" ||
    candidate.bindings === null
  )
    return false;
  const entries = Object.entries(candidate.bindings);
  return (
    entries.length <= MAXIMUM_WORKSTREAM_BRANCH_BINDINGS &&
    entries.every(
      ([branch, workstreamId]) =>
        BRANCH_NAME.test(branch) &&
        typeof workstreamId === "string" &&
        WORKSTREAM_ID.test(workstreamId),
    )
  );
}

export async function readWorkstreamBranchBindings(
  repositoryRoot: string,
): Promise<WorkstreamBranchBindings | null> {
  const content = await readWorkstreamSelectionFile(
    repositoryRoot,
    WORKSTREAM_BRANCH_BINDINGS_PATH,
    "workstream branch bindings",
  );
  if (content === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    value = null;
  }
  if (!validBindings(value))
    throw new RepositoryKnowledgeError(
      "knowledge_reconciliation_conflict",
      "The workstream branch bindings do not satisfy the v1 contract.",
    );
  return value;
}

export async function writeWorkstreamBranchBindings(
  repositoryRoot: string,
  value: WorkstreamBranchBindings,
): Promise<void> {
  const sorted: WorkstreamBranchBindings = {
    schemaVersion: 1,
    defaultBranch: value.defaultBranch,
    bindings: Object.fromEntries(
      Object.entries(value.bindings).sort(([left], [right]) => inOneOrder(left, right)),
    ),
  };
  if (!validBindings(sorted))
    throw new RepositoryKnowledgeError(
      "knowledge_reconciliation_conflict",
      "The workstream branch bindings do not satisfy the v1 contract.",
    );
  await writeWorkstreamSelectionFile(
    repositoryRoot,
    WORKSTREAM_BRANCH_BINDINGS_PATH,
    `${JSON.stringify(sorted)}\n`,
  );
}

/**
 * Removes the selected projection when the checked-out branch continues no workstream. The
 * projection is rebuildable from events and content-addressed snapshots, so nothing is lost.
 */
export async function clearCurrentWorkstreamProjection(repositoryRoot: string): Promise<void> {
  await rm(resolve(repositoryRoot, CURRENT_WORKSTREAM_PATH), { force: true });
}
