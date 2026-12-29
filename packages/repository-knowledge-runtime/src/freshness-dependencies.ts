import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  canonicalJson,
  sha256,
  loadRepositoryKnowledgePolicy,
  DOCUMENT_FRESHNESS_ASSESSMENT_CONTRACT,
  documentFreshnessDependencyDigest,
  documentFreshnessDependencyPaths,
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

export async function captureFreshnessDependencies(input: {
  root: string;
  finding: DocumentFreshnessFindingV1;
  evidence: DocumentFreshnessDependencyWitness["evidence"];
}): Promise<FreshnessDependencyCapture> {
  // What the judgment read: these stay bound to their exact Git objects.
  const judged = new Set([
    ...input.finding.connectedPathChanges.flatMap((change) => [
      change.path,
      ...(change.renamedTo === null ? [] : [change.renamedTo]),
    ]),
    ...input.evidence.map((item) => item.path),
  ]);
  const barred = [...judged].find((path) => !freshnessEvidencePathAllowed(path));
  if (barred !== undefined) return unbound("changed_path_not_readable", barred);
  const connected = [
    ...new Set([...judged, ...input.finding.references.map((ref) => ref.target)]),
  ].sort();
  const paths = connected.filter(freshnessEvidencePathAllowed);
  // ADR-1070: a path that is only linked and may not be read is named, never bound or read.
  const unread = connected.filter((path) => !freshnessEvidencePathAllowed(path));
  if (paths.length > MAXIMUM_FRESHNESS_DEPENDENCY_PATHS)
    return unbound("too_many_dependency_paths");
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
      ...(input.finding.removedNames === undefined
        ? {}
        : { removedNames: input.finding.removedNames.map((item) => item.name) }),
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

/** Recheck Git membership and exact working bytes; unrelated HEAD changes are harmless. */
export async function freshnessDependenciesCurrent(
  root: string,
  witness: DocumentFreshnessDependencyWitness,
): Promise<boolean> {
  try {
    if (
      witness.schemaVersion !== 1 ||
      witness.verificationContractHash !== DOCUMENT_FRESHNESS_ASSESSMENT_CONTRACT ||
      witness.policyHash !== sha256(canonicalJson(await loadRepositoryKnowledgePolicy(root))) ||
      documentFreshnessDependencyPaths(witness).length > MAXIMUM_FRESHNESS_DEPENDENCY_PATHS ||
      witness.evidence.length > MAXIMUM_FRESHNESS_DEPENDENCY_PATHS
    )
      return false;
    const found = await freshnessObjects(root, "HEAD", documentFreshnessDependencyPaths(witness));
    for (const object of witness.objects)
      if ((found.get(object.path)?.id ?? null) !== (object.objectName ?? null)) return false;
    for (const path of witness.directories ?? []) {
      if (found.get(path)?.kind !== "tree") return false;
      // A new file below it changes the status, so only its presence in the working tree counts.
      if (!(await lstat(resolve(root, path))).isDirectory()) return false;
    }
    // The judgment never read these bytes: an edit of a linked file leaves its answer as it was.
    for (const { path } of witness.references ?? []) {
      if (found.get(path)?.kind !== "blob") return false;
      if (!(await lstat(resolve(root, path))).isFile()) return false;
    }
    if (
      witness.objects.length > 0 &&
      (await freshnessGit(root, [
        "status",
        "--porcelain=v1",
        "-z",
        "--untracked-files=all",
        "--",
        ...witness.objects.map((object) => object.path),
      ])) !== ""
    )
      return false;
    for (const item of witness.evidence) {
      if (!freshnessEvidencePathAllowed(item.path)) return false;
      let target = root;
      let absent = false;
      for (const part of item.path.split("/")) {
        target = resolve(target, part);
        const stat = await lstat(target).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return null;
          throw error;
        });
        if (stat === null) {
          absent = true;
          break;
        }
        if (stat.isSymbolicLink()) return false;
      }
      if (absent) {
        if (
          !witness.objects.some((object) => object.path === item.path && object.objectName === null)
        )
          return false;
      } else if (sha256(await readFile(target)) !== item.hash) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export { documentFreshnessDependencyDigest };
