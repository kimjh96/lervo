import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  canonicalJson,
  sha256,
  loadRepositoryKnowledgePolicy,
  DOCUMENT_FRESHNESS_ASSESSMENT_CONTRACT,
  documentFreshnessDependencyDigest,
  documentFreshnessDependencyPaths,
  documentFreshnessQuestion,
  freshnessEvidencePathAllowed,
  MAXIMUM_FRESHNESS_DEPENDENCY_PATHS,
  type DocumentFreshnessFindingV1,
  type DocumentFreshnessDependencyWitness,
} from "@lervo/repository-knowledge";
import type { FreshnessEvidenceGap, FreshnessEvidenceGapReason } from "./freshness-evidence-gap.js";
import {
  FreshnessObjectKindError,
  freshnessGit,
  freshnessObjects,
} from "./freshness-git-evidence.js";

/** The witness of a finding's dependencies, or the gap that left it without one (ADR-1070). */
export type FreshnessDependencyCapture =
  | { witness: DocumentFreshnessDependencyWitness; gap: null }
  | { witness: null; gap: FreshnessEvidenceGap };

const unbound = (
  reason: FreshnessEvidenceGapReason,
  path: string | null = null,
): FreshnessDependencyCapture => ({ witness: null, gap: { reason, path } });

/** What the judgment read: these stay bound to their exact Git objects. */
const judgedPaths = (
  finding: DocumentFreshnessFindingV1,
  evidence: ReadonlyArray<{ path: string }>,
): Set<string> =>
  new Set([
    ...finding.connectedPathChanges.flatMap((change) => [
      change.path,
      ...(change.renamedTo === null ? [] : [change.renamedTo]),
    ]),
    ...evidence.map((item) => item.path),
  ]);

/** Every path a judgment read or its document links, in one order. */
const connectedPaths = (finding: DocumentFreshnessFindingV1, judged: ReadonlySet<string>) =>
  [...new Set([...judged, ...finding.references.map((ref) => ref.target)])].sort();

/** Whether one witness can bind what a judgment over `evidence` reads and links (ADR-1070). */
export function freshnessDependenciesFit(
  finding: DocumentFreshnessFindingV1,
  evidence: ReadonlyArray<{ path: string }>,
): boolean {
  const paths = connectedPaths(finding, judgedPaths(finding, evidence));
  return paths.filter(freshnessEvidencePathAllowed).length <= MAXIMUM_FRESHNESS_DEPENDENCY_PATHS;
}

export async function captureFreshnessDependencies(input: {
  root: string;
  finding: DocumentFreshnessFindingV1;
  evidence: DocumentFreshnessDependencyWitness["evidence"];
  /** The changed folders (ADR-1134) and files (ADR-1218) the judgment is told of by a list. */
  listed?: readonly string[];
}): Promise<FreshnessDependencyCapture> {
  const judged = judgedPaths(input.finding, input.evidence);
  const barred = [...judged].find((path) => !freshnessEvidencePathAllowed(path));
  if (barred !== undefined) return unbound("changed_path_not_readable", barred);
  const connected = connectedPaths(input.finding, judged);
  const paths = connected.filter(freshnessEvidencePathAllowed);
  // ADR-1070: a path that is only linked and may not be read is named, never bound or read.
  const unread = connected.filter((path) => !freshnessEvidencePathAllowed(path));
  if (paths.length > MAXIMUM_FRESHNESS_DEPENDENCY_PATHS)
    return unbound("too_many_dependency_paths");
  const question = documentFreshnessQuestion(input.finding);
  let policyHash: string;
  try {
    policyHash = sha256(canonicalJson(await loadRepositoryKnowledgePolicy(input.root)));
  } catch {
    return unbound("knowledge_policy_unreadable");
  }
  try {
    // ADR-0606: one Git process per batch of paths, not one per path.
    const found = await freshnessObjects(input.root, input.finding.currentRevision, paths);
    // ADR-0943: a directory that is only referred to depends on existing, not on its content.
    const directories: string[] = [];
    // ADR-1070: so does a file, though a later settlement still compares the object linked here.
    const references: Array<{ path: string; objectName: string }> = [];
    const objects: DocumentFreshnessDependencyWitness["objects"] = [];
    for (const path of paths) {
      const object = found.get(path) ?? null;
      if (object === null || judged.has(path))
        objects.push({ path, objectName: object?.id ?? null });
      else if (object.kind === "tree") directories.push(path);
      else references.push({ path, objectName: object.id });
    }
    const witness: DocumentFreshnessDependencyWitness = {
      schemaVersion: 1,
      policyHash,
      verificationContractHash: DOCUMENT_FRESHNESS_ASSESSMENT_CONTRACT,
      referenceDigest: sha256(canonicalJson(input.finding.references)),
      objects,
      ...(directories.length === 0 ? {} : { directories }),
      ...(references.length === 0 ? {} : { references }),
      ...(unread.length === 0 ? {} : { unread }),
      ...(input.listed === undefined || input.listed.length === 0
        ? {}
        : { listed: [...input.listed] }),
      ...(input.finding.removedNames === undefined
        ? {}
        : { removedNames: input.finding.removedNames.map((item) => item.name) }),
      ...(question === undefined ? {} : { question }),
      evidence: input.evidence,
    };
    return { witness, gap: null };
  } catch (error) {
    return unbound(
      error instanceof FreshnessObjectKindError
        ? "dependency_not_file_or_directory"
        : "dependencies_unreadable",
    );
  }
}

/**
 * The paths below `paths` where the checkout differs from HEAD, a moved file under both names.
 * It rejects when Git does not answer.
 */
export async function freshnessCheckoutEdits(
  root: string,
  paths: readonly string[],
): Promise<string[]> {
  if (paths.length === 0) return [];
  const status = await freshnessGit(root, [
    "status",
    "--porcelain=v1",
    "-z",
    "--no-renames",
    "--untracked-files=all",
    "--",
    ...paths,
  ]);
  return status
    .split("\0")
    .filter((entry) => entry !== "")
    .map((entry) => entry.slice(3));
}

const movedOn = (path: string | null): FreshnessEvidenceGap => ({
  reason: "dependency_moved_on",
  path,
});

/** The first path that is not what HEAD held when it was bound, or null when all still are. */
function dependencyMovedInHead(
  witness: DocumentFreshnessDependencyWitness,
  found: Awaited<ReturnType<typeof freshnessObjects>>,
): FreshnessEvidenceGap | null {
  for (const object of witness.objects)
    if ((found.get(object.path)?.id ?? null) !== (object.objectName ?? null))
      return movedOn(object.path);
  for (const path of witness.directories ?? [])
    if (found.get(path)?.kind !== "tree") return movedOn(path);
  // The judgment never read these bytes: an edit of a linked file leaves its answer as it was.
  for (const { path } of witness.references ?? [])
    if (found.get(path)?.kind !== "blob") return movedOn(path);
  return null;
}

/** The linked paths that HEAD holds and the checkout does not, as an uncommitted edit left them. */
async function linkedPathsGone(
  root: string,
  witness: DocumentFreshnessDependencyWitness,
): Promise<string[]> {
  const gone: string[] = [];
  const linked = [
    // A new file below a directory changes the status, so only its presence counts.
    ...(witness.directories ?? []).map((path) => ({ path, directory: true })),
    ...(witness.references ?? []).map(({ path }) => ({ path, directory: false })),
  ];
  for (const { path, directory } of linked) {
    const stat = await lstat(resolve(root, path)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
      throw error;
    });
    if (stat === null || !(directory ? stat.isDirectory() : stat.isFile())) gone.push(path);
  }
  return gone;
}

/**
 * Whether Git reads the working file as the object that was bound. A checkout may keep other line
 * endings than its objects, or another filter's form, and is no edit then.
 */
async function sameObjectToGit(
  root: string,
  witness: DocumentFreshnessDependencyWitness,
  path: string,
): Promise<boolean> {
  const bound = witness.objects.find((object) => object.path === path)?.objectName ?? null;
  return bound !== null && (await freshnessGit(root, ["hash-object", "--", path])).trim() === bound;
}

/** Whether the working file still holds what the evidence cites, never through a link. */
async function evidenceHeld(
  root: string,
  witness: DocumentFreshnessDependencyWitness,
  item: DocumentFreshnessDependencyWitness["evidence"][number],
): Promise<boolean> {
  if (!freshnessEvidencePathAllowed(item.path)) return false;
  let target = root;
  for (const part of item.path.split("/")) {
    target = resolve(target, part);
    const stat = await lstat(target).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (stat === null)
      return witness.objects.some(
        (object) => object.path === item.path && object.objectName === null,
      );
    if (stat.isSymbolicLink()) return false;
    // What a list shows of a folder holds while its bound tree does, which was compared before.
    if (stat.isDirectory() && target === resolve(root, item.path))
      return witness.listed?.includes(item.path) ?? false;
  }
  return (
    sha256(await readFile(target)) === item.hash ||
    (await sameObjectToGit(root, witness, item.path))
  );
}

/**
 * Rechecks Git membership and exact working bytes; unrelated HEAD changes are harmless. Empty when
 * the witness still holds. Otherwise each gap says what no longer does (ADR-1070).
 */
export async function freshnessDependencyDrift(
  root: string,
  witness: DocumentFreshnessDependencyWitness,
): Promise<FreshnessEvidenceGap[]> {
  try {
    if (
      witness.schemaVersion !== 1 ||
      witness.verificationContractHash !== DOCUMENT_FRESHNESS_ASSESSMENT_CONTRACT ||
      witness.policyHash !== sha256(canonicalJson(await loadRepositoryKnowledgePolicy(root))) ||
      documentFreshnessDependencyPaths(witness).length > MAXIMUM_FRESHNESS_DEPENDENCY_PATHS ||
      witness.evidence.length > MAXIMUM_FRESHNESS_DEPENDENCY_PATHS
    )
      return [movedOn(null)];
    const found = await freshnessObjects(root, "HEAD", documentFreshnessDependencyPaths(witness));
    const moved = dependencyMovedInHead(witness, found);
    if (moved !== null) return [moved];
    const edited = [
      ...(await linkedPathsGone(root, witness)),
      ...(await freshnessCheckoutEdits(
        root,
        witness.objects.map((object) => object.path),
      )),
    ];
    if (edited.length > 0)
      return edited.map((path) => ({ reason: "dependency_edited_in_checkout", path }));
    for (const item of witness.evidence)
      if (!(await evidenceHeld(root, witness, item))) return [movedOn(item.path)];
    return [];
  } catch {
    return [{ reason: "dependencies_unreadable", path: null }];
  }
}

/** Whether the witness still holds, for a judgment that only needs to know that. */
export async function freshnessDependenciesCurrent(
  root: string,
  witness: DocumentFreshnessDependencyWitness,
): Promise<boolean> {
  return (await freshnessDependencyDrift(root, witness)).length === 0;
}

export { documentFreshnessDependencyDigest };
