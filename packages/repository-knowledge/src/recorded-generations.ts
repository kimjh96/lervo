import { readFile } from "node:fs/promises";
import { posix, resolve } from "node:path";

import { allInOrder } from "./all-in-order.js";
import { listKnowledgeArtifactPaths, shardedKnowledgeArtifactPath } from "./artifact-paths.js";
import { fileHash } from "./file-placement.js";
import { sha256 } from "./integrity.js";
import { repositoryOwnedEntrypoints } from "./recorded-entrypoints.js";
import {
  legacyStructuralBundleDirectory,
  legacyStructuralConceptDirectory,
  legacyStructuralManifestDirectory,
  structuralBundleDirectory,
  structuralConceptDirectory,
  structuralManifestDirectory,
  structuralManifestPath,
} from "./structural-projection.js";
import { unfinishedStructuralWrites } from "./unfinished-structural-writes.js";

export interface GeneratedOutputRecord {
  path: string;
  contentHash: string;
}

export interface GenerationManifest {
  schemaVersion: 1 | 2;
  generationId: string;
  projectId: string;
  sourceSnapshotId: string;
  compiler: {
    id: "lervo.structural";
    version: "1" | "2";
    capability: "bounded_read_only_no_tools";
  };
  outputs: GeneratedOutputRecord[];
}

const manifestDirectories = [
  legacyStructuralManifestDirectory,
  structuralManifestDirectory,
  ".lervo/generated/semantic-manifests",
] as const;

/**
 * The manifests of this checkout by their directories, or a refusal of a directory that holds
 * anything else.
 */
export function generationManifestPaths(
  root: string,
): Promise<Array<{ directory: (typeof manifestDirectories)[number]; paths: string[] }>> {
  return allInOrder(
    manifestDirectories.map(async (directory) => ({
      directory,
      paths: await listKnowledgeArtifactPaths({
        root,
        directory,
        extension: "json",
        maximumFiles: 20_000,
      }),
    })),
  );
}

/** What one checkout records as Lervo's output. */
export interface RecordedGenerations {
  paths: ReadonlySet<string>;
  structuralPaths: ReadonlySet<string>;
  hashes: ReadonlyMap<string, ReadonlySet<string>>;
  structuralManifestPaths: ReadonlySet<string>;
  /** Each output the current structural manifest records, with the hash it records. */
  currentStructuralOutputs: ReadonlyMap<string, string>;
}

/**
 * What this checkout records as Lervo's output: its manifests, and the writes that never ended.
 * Nothing else grants write ownership.
 */
export async function recordedGenerations(root: string): Promise<RecordedGenerations> {
  const paths = new Set<string>();
  const structuralPaths = new Set<string>();
  const hashes = new Map<string, Set<string>>();
  const structuralManifestPaths = new Set<string>();
  const currentStructuralOutputs = new Map<string, string>();
  for (const {
    directory: relativeDirectory,
    paths: manifestFiles,
  } of await generationManifestPaths(root)) {
    for (const manifestPath of manifestFiles) {
      try {
        const manifestBytes = await readFile(resolve(root, manifestPath));
        const value = JSON.parse(manifestBytes.toString("utf8")) as Partial<GenerationManifest> & {
          kind?: unknown;
        };
        if (
          (value.schemaVersion !== 1 && value.schemaVersion !== 2) ||
          typeof value.generationId !== "string" ||
          typeof value.projectId !== "string" ||
          typeof value.sourceSnapshotId !== "string" ||
          !Array.isArray(value.outputs) ||
          !value.outputs.every(
            (output) => typeof output?.path === "string" && typeof output.contentHash === "string",
          )
        )
          continue;
        if (
          (relativeDirectory === legacyStructuralManifestDirectory ||
            relativeDirectory === structuralManifestDirectory) &&
          (value.compiler?.id !== "lervo.structural" ||
            !["1", "2"].includes(value.compiler.version) ||
            value.compiler.capability !== "bounded_read_only_no_tools")
        )
          continue;
        if (
          relativeDirectory === ".lervo/generated/semantic-manifests" &&
          value.kind !== "semantic"
        )
          continue;
        if (
          relativeDirectory === legacyStructuralManifestDirectory ||
          relativeDirectory === structuralManifestDirectory
        ) {
          structuralManifestPaths.add(manifestPath);
          const manifestHashes = hashes.get(manifestPath) ?? new Set<string>();
          manifestHashes.add(sha256(manifestBytes));
          hashes.set(manifestPath, manifestHashes);
        }
        for (const output of value.outputs) {
          if (typeof output?.path !== "string" || typeof output.contentHash !== "string") continue;
          const outputPath = posix.normalize(output.path);
          if (manifestPath === structuralManifestPath)
            currentStructuralOutputs.set(outputPath, output.contentHash);
          const canonicalPath = canonicalGeneratedArtifactPath(outputPath);
          for (const recordedPath of canonicalPath === outputPath
            ? [outputPath]
            : [outputPath, canonicalPath]) {
            paths.add(recordedPath);
            if (
              relativeDirectory === legacyStructuralManifestDirectory ||
              relativeDirectory === structuralManifestDirectory
            )
              structuralPaths.add(recordedPath);
            const values = hashes.get(recordedPath);
            if (values === undefined) hashes.set(recordedPath, new Set([output.contentHash]));
            else values.add(output.contentHash);
          }
        }
      } catch {
        // Invalid old manifests are diagnosed by lint; they never grant write ownership.
      }
    }
  }
  for (const { path, hashes: written } of await unfinishedStructuralWrites(root)) {
    const values = new Set([...(hashes.get(path) ?? []), ...written]);
    hashes.set(path, values);
    // Without these bytes the path is free again, for a person's file too.
    if (!values.has((await fileHash(resolve(root, path))) ?? "")) continue;
    paths.add(path);
    structuralPaths.add(path);
  }
  for (const path of await repositoryOwnedEntrypoints(root, hashes)) {
    paths.delete(path);
    structuralPaths.delete(path);
  }
  return { paths, structuralPaths, hashes, structuralManifestPaths, currentStructuralOutputs };
}

const generatedArtifactRegistries = [
  { directory: legacyStructuralBundleDirectory, extension: "yaml" as const },
  { directory: legacyStructuralConceptDirectory, extension: "yaml" as const },
  { directory: structuralBundleDirectory, extension: "yaml" as const },
  { directory: structuralConceptDirectory, extension: "yaml" as const },
  { directory: ".lervo/knowledge/claims", extension: "yaml" as const },
  { directory: ".lervo/knowledge/relations", extension: "yaml" as const },
  { directory: ".lervo/knowledge/source-lineage", extension: "yaml" as const },
  { directory: ".lervo/knowledge/instruction-bridges", extension: "yaml" as const },
  { directory: ".lervo/generated/semantic-manifests", extension: "json" as const },
].map((registry) => ({
  ...registry,
  prefix: `${registry.directory}/`,
  suffix: `.${registry.extension}`,
}));

function canonicalGeneratedArtifactPath(path: string): string {
  for (const registry of generatedArtifactRegistries) {
    const { prefix, suffix } = registry;
    if (!path.startsWith(prefix)) continue;
    const name = path.slice(prefix.length);
    if (name.includes("/") || !name.endsWith(suffix)) return path;
    const id = name.slice(0, -suffix.length);
    try {
      return shardedKnowledgeArtifactPath(registry.directory, id, registry.extension);
    } catch {
      return path;
    }
  }
  return path;
}

export async function recordedGeneratedKnowledgePaths(
  repositoryRoot: string,
): Promise<ReadonlySet<string>> {
  return (await recordedGenerations(resolve(repositoryRoot))).paths;
}

export async function matchesRecordedStructuralGeneration(
  repositoryRoot: string,
  path: string,
  contentHash: string,
): Promise<boolean> {
  const previous = await recordedGenerations(resolve(repositoryRoot));
  return previous.structuralPaths.has(path) && previous.hashes.get(path)?.has(contentHash) === true;
}
