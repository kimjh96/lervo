import { createHash } from "node:crypto";
import { CONVERGENCE_ASSET_DISPOSITIONS_PATH } from "./asset-disposition-manifest.js";
import { toolGeneratedManifestCleanup } from "./tool-generated-asset-dispositions.js";
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";
import {
  documentNormalizationRecordSource,
  inspectConfiguredDocumentNormalization,
  instructionBridgeEntrypoints,
  isDocumentFormatOwnershipSource,
  isInstructionBridgeRecordPath,
  LERVO_KNOWLEDGE_COMMIT_EMAIL,
  rebindInstructionBridgeRecord,
} from "@lervo/repository-knowledge";
import type { ArtifactStore, OutboxStore } from "@lervo/storage-contract";

import { canonicalDraftKey, integratedCanonicalDrafts } from "./canonical-disposition-ledger.js";
import { CONVERGENCE_HOST_TRAILER, knowledgeOutputCommitGrant } from "./convergence-owner-fence.js";
import type { ConvergenceApprovedEffect } from "./effect-source-fence.js";
import { KnowledgeConvergenceRuntimeError } from "./failure.js";
import {
  knowledgeOutputFormatTargets,
  readRevisionFiles,
  revisionFormatOwnershipSources,
} from "./knowledge-output-format-scope.js";
import {
  formatKnowledgeOutputFiles,
  loadRepositoryKnowledgeOutputFormatter,
  restoreKnowledgeOutputFiles,
  restoreUnchangedKnowledgeOutputFiles,
  type KnowledgeOutputFormatter,
} from "./knowledge-output-formatter.js";

const execute = promisify(execFile);
const RECORD_ROOT = ".lervo/knowledge/document-normalizations/";
export const KNOWLEDGE_OUTPUT_COMMIT_AUTHOR = {
  name: "Lervo Knowledge",
  email: LERVO_KNOWLEDGE_COMMIT_EMAIL,
};
// Lervo both authors and commits its own outputs, so the commit never depends on a developer or
// runner identity; without one, `git commit` fails before writing anything. A resident started
// from an AI's session inherits its variables; they are cleared so the commit gate, which holds an
// AI's commit that changes an owner rule, sees Lervo's own commit as no AI's.
export const KNOWLEDGE_OUTPUT_COMMIT_IDENTITY = {
  GIT_AUTHOR_NAME: KNOWLEDGE_OUTPUT_COMMIT_AUTHOR.name,
  GIT_AUTHOR_EMAIL: KNOWLEDGE_OUTPUT_COMMIT_AUTHOR.email,
  GIT_COMMITTER_NAME: KNOWLEDGE_OUTPUT_COMMIT_AUTHOR.name,
  GIT_COMMITTER_EMAIL: KNOWLEDGE_OUTPUT_COMMIT_AUTHOR.email,
  LERVO_AGENT_ID: "",
  CLAUDE_CODE_SESSION_ID: "",
  CODEX_THREAD_ID: "",
};

const sha256 = (bytes: Buffer | string) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

async function git(root: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  const { stdout } = await execute("git", ["-C", root, ...args], {
    maxBuffer: 64 * 1024 * 1024,
    ...(env === undefined ? {} : { env: { ...process.env, ...env } }),
  });
  return stdout;
}

async function headBlob(root: string, path: string): Promise<Buffer | null> {
  try {
    const { stdout } = await execute("git", ["-C", root, "cat-file", "blob", `HEAD:${path}`], {
      encoding: "buffer",
      maxBuffer: 64 * 1024 * 1024,
    });
    return stdout;
  } catch {
    return null;
  }
}

/** Commit only on a normal branch with no Git operation or concurrent index writer. */
export async function knowledgeOutputCommitSafe(root: string): Promise<boolean> {
  try {
    await git(root, ["symbolic-ref", "-q", "HEAD"]);
  } catch {
    return false;
  }
  for (const path of await operationMarkerPaths(root))
    if (existsSync(resolve(root, path))) return false;
  return true;
}

/**
 * Git's in-progress operations. A rebase runs exactly while `rebase-merge` or `rebase-apply`
 * exists, which is how Git itself tells. A `REBASE_HEAD` left behind without them names no running
 * operation, so it does not hold a commit.
 */
const OPERATION_MARKERS = [
  "MERGE_HEAD",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "rebase-merge",
  "rebase-apply",
  "BISECT_LOG",
  "index.lock",
];

/**
 * Each marker's `--git-path`, in marker order. One `rev-parse` prints every path as its own
 * invocation would, one per line; a path containing a line break resolves marker by marker.
 */
async function operationMarkerPaths(root: string): Promise<string[]> {
  const lines = (
    await git(root, ["rev-parse", ...OPERATION_MARKERS.flatMap((marker) => ["--git-path", marker])])
  ).split("\n");
  if (lines.length === OPERATION_MARKERS.length + 1 && lines.at(-1) === "")
    return lines.slice(0, -1).map((line) => line.trim());
  const paths: string[] = [];
  for (const marker of OPERATION_MARKERS)
    paths.push((await git(root, ["rev-parse", "--git-path", marker])).trim());
  return paths;
}

function dirtyPaths(status: string): Map<string, "deleted" | "present"> {
  const paths = new Map<string, "deleted" | "present">();
  const entries = status.split("\0");
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]!;
    if (entry.length < 4) continue;
    const code = entry.slice(0, 2);
    paths.set(entry.slice(3), code.includes("D") ? "deleted" : "present");
    // Renames carry their original path in the next entry; both sides must stay eligible.
    if (code.includes("R") || code.includes("C")) index++;
  }
  return paths;
}

export interface KnowledgeOutputSelectionInput {
  dirty: ReadonlyMap<string, "deleted" | "present">;
  /** Committed `HEAD` content hash, or null when absent. */
  head: (path: string) => Promise<string | null>;
  current: (path: string) => string;
  /** Integrated draft `(path, hash)` keys mapped to the preimage hash they replaced. */
  drafts: ReadonlyMap<string, string | null>;
  /** Current reviewed normalization records with their exact source binding. */
  records: readonly {
    path: string;
    reviewedRewritePaths: readonly string[];
    source: { sourcePath: string; sourceContentHash: string };
  }[];
  /** Source binding of a deleted record as committed in `HEAD`. */
  deletedRecordSource: (path: string) => Promise<{ sourcePath: string } | null>;
  /** Committed bytes of an instruction bridge record, or null when absent. */
  committedBridge: (path: string) => Promise<Uint8Array | null>;
}

/**
 * Select dirty paths whose exact bytes are reviewed Lervo output over committed preimages:
 * integrated drafts, normalization of committed or drafted sources, and their records.
 * Content the developer has not committed is never selected. A selected entrypoint takes its
 * instruction bridge record along; when that record also binds uncommitted developer bytes, the
 * entrypoint waits, since committing it alone would leave the committed binding stale (ADR-0912).
 */
export async function selectSettledKnowledgeOutputs(
  input: KnowledgeOutputSelectionInput,
): Promise<string[]> {
  const selected = await reviewedOutputs(input, new Set());
  const bridges = await settledInstructionBridges(input, selected);
  const settled =
    bridges.waiting.size === 0 ? selected : await reviewedOutputs(input, bridges.waiting);
  return [...settled, ...bridges.records].sort();
}

/** The dirty bridge records that go with `selected`, and the entrypoints whose record cannot. */
async function settledInstructionBridges(
  input: KnowledgeOutputSelectionInput,
  selected: ReadonlySet<string>,
): Promise<{ records: string[]; waiting: Set<string> }> {
  const records: string[] = [];
  const waiting = new Set<string>();
  for (const [path, state] of input.dirty) {
    if (state !== "present" || !isInstructionBridgeRecordPath(path)) continue;
    const committed = await input.committedBridge(path);
    if (committed === null) continue;
    const entrypoints = instructionBridgeEntrypoints(committed);
    const settling = entrypoints.filter((name) => selected.has(name));
    if (settling.length === 0) continue;
    const after = new Map<string, string | null>();
    for (const name of entrypoints)
      after.set(name, selected.has(name) ? input.current(name) : await input.head(name));
    const rebound = rebindInstructionBridgeRecord(committed, (name) => after.get(name) ?? null);
    if (rebound !== null && sha256(rebound) === input.current(path)) records.push(path);
    else for (const name of settling) waiting.add(name);
  }
  return { records, waiting };
}

async function reviewedOutputs(
  input: KnowledgeOutputSelectionInput,
  waiting: ReadonlySet<string>,
): Promise<Set<string>> {
  const selected = new Set<string>();
  for (const [path, state] of input.dirty) {
    if (state !== "present" || waiting.has(path)) continue;
    const key = canonicalDraftKey(path, input.current(path));
    if (input.drafts.has(key) && input.drafts.get(key) === (await input.head(path)))
      selected.add(path);
  }
  // Accept committed bytes, or an integrated draft whose own preimage is committed.
  const committedSource = async (path: string, contentHash: string) => {
    const head = await input.head(path);
    const draft = canonicalDraftKey(path, contentHash);
    return head === contentHash || (input.drafts.has(draft) && input.drafts.get(draft) === head);
  };
  const committedSources = new Set<string>();
  for (const record of input.records) {
    if (record.reviewedRewritePaths.some((path) => waiting.has(path))) continue;
    if (!(await committedSource(record.source.sourcePath, record.source.sourceContentHash)))
      continue;
    committedSources.add(record.source.sourcePath);
    for (const path of [record.path, ...record.reviewedRewritePaths])
      if (input.dirty.get(path) === "present") selected.add(path);
    if (input.dirty.get(record.source.sourcePath) === "deleted")
      selected.add(record.source.sourcePath);
  }
  // A superseded record of the same committed source is retired with its replacement.
  for (const [path, state] of input.dirty) {
    if (state !== "deleted" || !path.startsWith(RECORD_ROOT)) continue;
    const source = await input.deletedRecordSource(path);
    if (source && committedSources.has(source.sourcePath)) selected.add(path);
  }
  return selected;
}

/**
 * Formats the selected outputs that the repository formatter owns after the commit, plus clean
 * paths a retired normalization record released from lifecycle ownership, so the commit never
 * hands the formatter unformatted bytes. Lifecycle-owned outputs stay byte-exact, and a released
 * path with uncommitted edits is left to its developer. Returns the paths to commit, the
 * replaced content of every formatted path, and the content written in its place.
 */
export async function formatSettledKnowledgeOutputs(input: {
  repositoryRoot: string;
  formatter: KnowledgeOutputFormatter;
  selected: readonly string[];
  dirty: ReadonlyMap<string, "deleted" | "present">;
}): Promise<{ paths: string[]; replaced: Map<string, string>; formatted: Map<string, string> }> {
  const root = input.repositoryRoot;
  const after = await revisionFormatOwnershipSources(root, "HEAD");
  const changedSources = input.selected.filter(isDocumentFormatOwnershipSource);
  const before = await readRevisionFiles(root, "HEAD", changedSources);
  for (const path of changedSources)
    if (input.dirty.get(path) === "deleted") after.delete(path);
    else after.set(path, readFileSync(resolve(root, path), "utf8"));
  const selected = new Set(input.selected);
  const targets = knowledgeOutputFormatTargets({
    changedPresentPaths: input.selected.filter((path) => input.dirty.get(path) === "present"),
    changedSourcesBefore: before,
    sourcesAfter: after,
  }).filter((path) => selected.has(path) || !input.dirty.has(path));
  const formatted = new Map<string, string>();
  const replaced = await formatKnowledgeOutputFiles({
    formatter: input.formatter,
    directory: root,
    paths: targets,
    written: formatted,
  });
  return {
    paths: [...new Set([...input.selected, ...replaced.keys()])].sort(),
    replaced,
    formatted,
  };
}

async function observeDirtyPaths(root: string) {
  return dirtyPaths(await git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]));
}

/** Observe the repository and select its settled reviewed knowledge outputs. */
export async function settledKnowledgeOutputPaths(input: {
  repositoryRoot: string;
  events: OutboxStore;
  artifacts: ArtifactStore;
  dirty?: ReadonlyMap<string, "deleted" | "present">;
}): Promise<string[]> {
  const root = input.repositoryRoot;
  const dirty = input.dirty ?? (await observeDirtyPaths(root));
  if (!dirty.size) return [];
  const reviewed = await reviewedKnowledgeOutputPaths(input, root, dirty);
  // ADR-0491: a rebind that only dropped tool-generated asset declarations settles the manifest.
  const manifest =
    dirty.get(CONVERGENCE_ASSET_DISPOSITIONS_PATH) === "present" &&
    (await toolGeneratedManifestCleanup({
      root,
      committed: await headBlob(root, CONVERGENCE_ASSET_DISPOSITIONS_PATH),
      current: readFileSync(resolve(root, CONVERGENCE_ASSET_DISPOSITIONS_PATH)),
    }))
      ? [CONVERGENCE_ASSET_DISPOSITIONS_PATH]
      : [];
  return [...new Set([...reviewed, ...manifest])].sort();
}

async function reviewedKnowledgeOutputPaths(
  input: { events: OutboxStore; artifacts: ArtifactStore },
  root: string,
  dirty: ReadonlyMap<string, "deleted" | "present">,
): Promise<string[]> {
  const current = (path: string) => sha256(readFileSync(resolve(root, path)));
  const drafts = await integratedCanonicalDrafts(input.events, input.artifacts);
  // Every reviewed output is either an integrated draft or travels with a dirty normalization
  // record, so a tree with neither skips the full normalization inspection at stage boundaries.
  if (
    ![...dirty].some(
      ([path, state]) =>
        path.startsWith(RECORD_ROOT) ||
        (state === "present" && drafts.has(canonicalDraftKey(path, current(path)))),
    )
  )
    return [];
  const normalization = await inspectConfiguredDocumentNormalization({ repositoryRoot: root });
  return selectSettledKnowledgeOutputs({
    dirty,
    head: async (path) => {
      const committed = await headBlob(root, path);
      return committed === null ? null : sha256(committed);
    },
    current,
    drafts,
    records: normalization.records.flatMap((record) => {
      if (record.status !== "current") return [];
      const source = documentNormalizationRecordSource(
        readFileSync(resolve(root, record.path), "utf8"),
      );
      return source ? [{ ...record, source }] : [];
    }),
    deletedRecordSource: async (path) => {
      const committed = await headBlob(root, path);
      return committed && documentNormalizationRecordSource(committed.toString("utf8"));
    },
    committedBridge: (path) => headBlob(root, path),
  });
}

/**
 * Settled background knowledge lands as its own commit, so developers never inherit unexplained
 * working-tree edits. Only the selected paths are committed; any other staged work stays staged.
 */
export async function commitSettledKnowledgeOutputs(input: {
  repositoryRoot: string;
  events: OutboxStore;
  artifacts: ArtifactStore;
  obligationId: string;
  /**
   * An exact source fence run immediately before `git add`, after every other await here. It must
   * accept only the snapshot the caller bound plus these formatting effects. It is synchronous:
   * the `undefined` return type rejects an async function, and a returned value fails closed.
   */
  fenceBeforeStaging: (formatEffects: readonly ConvergenceApprovedEffect[]) => undefined;
  /** The repository formatter; omitted loads the repository's own, null skips formatting. */
  formatter?: KnowledgeOutputFormatter | null;
}): Promise<{
  committed: string[];
  head: { before: string; after: string } | null;
  /** Byte changes formatting made to committed paths, approved effects of the stage receipt. */
  formatEffects?: ConvergenceApprovedEffect[];
}> {
  const root = input.repositoryRoot;
  if (!(await knowledgeOutputCommitSafe(root))) return { committed: [], head: null };
  // ADR-0466: only the convergence owner commits; a non-owner leaves the bytes for the owner.
  const grant = await knowledgeOutputCommitGrant(root);
  if (!grant.allowed) return { committed: [], head: null };
  const dirty = await observeDirtyPaths(root);
  const selected = await settledKnowledgeOutputPaths({ ...input, dirty });
  if (!selected.length) return { committed: [], head: null };
  const formatter =
    input.formatter === undefined
      ? await loadRepositoryKnowledgeOutputFormatter(root)
      : input.formatter;
  const { paths, replaced, formatted } =
    formatter === null
      ? {
          paths: selected,
          replaced: new Map<string, string>(),
          formatted: new Map<string, string>(),
        }
      : await formatSettledKnowledgeOutputs({ repositoryRoot: root, formatter, selected, dirty });
  const before = (await git(root, ["rev-parse", "HEAD"])).trim();
  try {
    // A formatted path may hold only what the formatter wrote; anything else is refused.
    const fenced: unknown = input.fenceBeforeStaging(
      [...replaced].map(([path, content]) => ({
        path,
        beforeHash: sha256(content),
        afterHash: sha256(formatted.get(path)!),
      })),
    );
    if (fenced !== undefined) throw new KnowledgeConvergenceRuntimeError("source_bytes_changed");
  } catch (error) {
    // Only a file still holding the formatter's bytes is restored; a developer's later edit or
    // deletion stays.
    restoreUnchangedKnowledgeOutputFiles(root, replaced, formatted);
    throw error;
  }
  try {
    await git(root, ["add", "-A", "--", ...paths]);
    await git(
      root,
      [
        "commit",
        "--only",
        "--quiet",
        "-m",
        "docs: apply reviewed background knowledge",
        "-m",
        `Lervo convergence ${input.obligationId} settled these reviewed outputs.`,
        ...(grant.hostHash === null
          ? []
          : ["-m", `${CONVERGENCE_HOST_TRAILER}: ${grant.hostHash}`]),
        "--",
        ...paths,
      ],
      KNOWLEDGE_OUTPUT_COMMIT_IDENTITY,
    );
  } catch {
    // A concurrent developer Git operation wins; the next idle cycle retries from the reviewed
    // bytes, which settled selection recognizes only before formatting.
    await restoreKnowledgeOutputFiles(root, replaced).catch(() => undefined);
    return { committed: [], head: null };
  }
  const after = (await git(root, ["rev-parse", "HEAD"])).trim();
  const parent = (await git(root, ["rev-parse", `${after}^`])).trim();
  if (parent !== before) return { committed: [], head: null };
  // The receipt approves only the formatter's own bytes, never whatever the file holds by now.
  const formatEffects = [...replaced].map(([path, content]) => ({
    path,
    beforeHash: sha256(content),
    afterHash: sha256(formatted.get(path)!),
  }));
  return { committed: paths, head: { before, after }, formatEffects };
}
