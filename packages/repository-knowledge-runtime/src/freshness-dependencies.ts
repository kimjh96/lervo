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
import { freshnessGit, freshnessObjects } from "./freshness-git-evidence.js";

export async function captureFreshnessDependencies(input: {
  root: string;
  finding: DocumentFreshnessFindingV1;
  evidence: DocumentFreshnessDependencyWitness["evidence"];
}): Promise<DocumentFreshnessDependencyWitness | null> {
  // What the judgment read: these stay bound to their exact Git objects.
  const judged = new Set([
    ...input.finding.connectedPathChanges.flatMap((change) => [
      change.path,
      ...(change.renamedTo === null ? [] : [change.renamedTo]),
    ]),
    ...input.evidence.map((item) => item.path),
  ]);
  const paths = [
    ...new Set([...judged, ...input.finding.references.map((ref) => ref.target)]),
  ].sort();
  if (
    paths.length > MAXIMUM_FRESHNESS_DEPENDENCY_PATHS ||
    paths.some((path) => !freshnessEvidencePathAllowed(path))
  )
    return null;
  try {
    // ADR-0606: one Git process per batch of paths, not one per path.
    const found = await freshnessObjects(input.root, input.finding.currentRevision, paths);
    // ADR-0943: a directory that is only referred to depends on existing, not on its content.
    const directories = paths.filter(
      (path) => !judged.has(path) && found.get(path)?.kind === "tree",
    );
    const objects = paths
      .filter((path) => !directories.includes(path))
      .map((path) => ({ path, objectName: found.get(path)?.id ?? null }));
    return {
      schemaVersion: 1,
      policyHash: sha256(canonicalJson(await loadRepositoryKnowledgePolicy(input.root))),
      verificationContractHash: DOCUMENT_FRESHNESS_ASSESSMENT_CONTRACT,
      referenceDigest: sha256(canonicalJson(input.finding.references)),
      objects,
      ...(directories.length === 0 ? {} : { directories }),
      ...(input.finding.removedNames === undefined
        ? {}
        : { removedNames: input.finding.removedNames.map((item) => item.name) }),
      evidence: input.evidence,
    };
  } catch {
    return null;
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
