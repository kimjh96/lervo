// What the relation web takes from a checkout besides its documents and file list.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  defaultDecisionTaxonomy,
  LervoProjectError,
  loadDecisionTaxonomy,
  loadProjectManifest,
  type DecisionTaxonomy,
} from "@lervo/project";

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

/** The packages the manifests among `files` name, by directory. */
export async function relationWorkspacePackages(
  root: string,
  files: readonly string[],
): Promise<RelationWorkspacePackage[]> {
  const packages = await Promise.all(
    files
      .filter(relationPackageManifest)
      .sort()
      .map(async (path) => {
        try {
          const name = (
            JSON.parse(await readFile(resolve(root, path), "utf8")) as { name?: unknown }
          ).name;
          return typeof name === "string"
            ? { name, directory: relationPackageDirectory(path) }
            : null;
        } catch {
          return null;
        }
      }),
  );
  return packages.filter((item): item is RelationWorkspacePackage => item !== null);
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
