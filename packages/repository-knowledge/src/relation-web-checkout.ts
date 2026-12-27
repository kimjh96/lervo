// What the relation web takes from a checkout besides its documents and file list.
import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  defaultDecisionTaxonomy,
  LervoProjectError,
  loadDecisionTaxonomy,
  loadProjectManifest,
  type DecisionTaxonomy,
} from "@lervo/project";

import { fileStampRacy } from "./file-stamp.js";
import type { RelationLineageRecord, RelationWorkspacePackage } from "./relation-web-model.js";
import { loadDocumentMoveLineages } from "./source-lineage.js";

/**
 * The layout the relation web classifies a checkout's documents with: an uninitialized checkout has
 * no tracked layout yet; an invalid one is a failure.
 */
export async function relationWebTaxonomy(root: string): Promise<DecisionTaxonomy> {
  try {
    return await loadDecisionTaxonomy(root);
  } catch (error) {
    if (error instanceof LervoProjectError && error.code === "not_initialized")
      return defaultDecisionTaxonomy;
    throw error;
  }
}

/** Where the workspace keeps its packages: one directory each, with the manifest that names it. */
const PACKAGE_MANIFEST = /^((?:apps|packages)\/[^/]+)\/package\.json$/u;

/** Whether a path is a workspace package's manifest, which names the package. */
export function relationPackageManifest(path: string): boolean {
  return PACKAGE_MANIFEST.test(path);
}

/** The package directory of a path `relationPackageManifest` accepts. */
export function relationPackageDirectory(manifest: string): string {
  return manifest.replace(PACKAGE_MANIFEST, "$1");
}

/**
 * Whether the manifest at `file` was there, unwritten since before `beganAt`, once it was read. Only
 * then does the next look at it need Git to name it.
 */
async function manifestSettled(file: string, beganAt: Date): Promise<boolean> {
  try {
    const info = await lstat(file, { bigint: true });
    return info.isFile() && !fileStampRacy(info, beganAt.getTime());
  } catch {
    return false;
  }
}

/**
 * The packages the manifests among `files` name, by directory. `recheck` are the manifests that may
 * have held something else while they were read, while Git sees no difference later: `beganAt` is a
 * time no later than the call, and null vouches for none.
 */
export async function relationWorkspacePackages(
  root: string,
  files: readonly string[],
  beganAt: Date | null,
): Promise<{ packages: RelationWorkspacePackage[]; recheck: string[] }> {
  const recheck: string[] = [];
  const packages = await Promise.all(
    files
      .filter(relationPackageManifest)
      .sort()
      .map(async (path) => {
        const file = resolve(root, path);
        const text = await readFile(file, "utf8").catch(() => null);
        if (text === null || beganAt === null || !(await manifestSettled(file, beganAt)))
          recheck.push(path);
        try {
          const name = (JSON.parse(text ?? "null") as { name?: unknown } | null)?.name;
          return typeof name === "string"
            ? { name, directory: relationPackageDirectory(path) }
            : null;
        } catch {
          return null;
        }
      }),
  );
  return { packages: packages.filter((item) => item !== null), recheck };
}

/**
 * Reviewed document moves, splits, and merges. A deleted or merged move closure retires or
 * redirects the moved path; a split record keeps its source and names one destination.
 */
export async function relationLineage(root: string): Promise<RelationLineageRecord[]> {
  let projectId: string | undefined;
  try {
    projectId = (await loadProjectManifest(root)).projectId;
  } catch {
    return [];
  }
  if (projectId === undefined) return [];
  const { records, structure } = await loadDocumentMoveLineages({
    repositoryRoot: root,
    projectId,
  });
  const moves = records.flatMap(({ file, value }): RelationLineageRecord[] => {
    const moved: RelationLineageRecord = {
      kind: "moved_to",
      from: value.fromPath,
      to: value.toPath,
      record: file,
    };
    if (value.closure?.kind === "document_deleted")
      return [moved, { kind: "retired", from: value.toPath, record: file }];
    if (value.closure?.kind === "document_merged")
      return [
        moved,
        {
          kind: "merged_into",
          from: value.toPath,
          to: value.closure.destinationPath,
          record: file,
        },
      ];
    return [moved];
  });
  return [
    ...moves,
    ...structure.map((item): RelationLineageRecord => ({
      kind: item.kind,
      from: item.sourcePath,
      to: item.destinationPath,
      record: item.file,
    })),
  ];
}
