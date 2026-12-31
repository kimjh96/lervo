import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { parse } from "yaml";

import { sha256 } from "./integrity.js";
import { mapKnowledgeReads } from "./knowledge-read-scheduling.js";
import type { ConceptSidecarCache } from "./concept-sidecar-cache.js";
import {
  inventoryKnowledgeArtifactPaths,
  listKnowledgeArtifactPaths,
  shardedKnowledgeArtifactPath,
} from "./artifact-paths.js";
import { ConceptRegistryRefusalError, readConceptRegistryFile } from "./concept-registry-read.js";
import {
  legacyStructuralConceptDirectory,
  structuralBundleDirectory,
  structuralConceptDirectory,
} from "./structural-projection.js";

export interface StoredConcept {
  schemaVersion: 1;
  conceptId: string;
  title: string;
  path: string;
  ownership: "user" | "lervo_generated";
  publicationStatus?: "draft" | "stable" | "deprecated";
  publicationLanguage?: string;
  freshness?: "current" | "stale" | "unknown";
  sourceUnitVersionIds: string[];
  assurance?: "unreviewed" | "human_reviewed";
}

export interface StoredClaim {
  schemaVersion: 1;
  claimId: string;
  conceptId: string;
  statement: string;
  statementDigest: string;
  evidenceUnitVersionIds: string[];
  evidenceUnitIds?: string[];
  assurance: "human_reviewed";
  freshness: "current";
  reviewId: string;
}

export interface StoredRelation {
  schemaVersion: 1;
  relationId: string;
  from: { kind: "concept"; id: string };
  to: { kind: "concept"; id: string };
  type: "depends_on" | "constrains" | "related_to" | "supersedes" | "contradicts";
  evidenceUnitVersionIds: string[];
  evidenceUnitIds?: string[];
  assurance: "human_reviewed";
  freshness: "current";
  reviewId: string;
}

export interface StoredValue<T> {
  file: string;
  value: T | null;
  error?: string;
  /**
   * Set on a concept file Lervo held instead of reading: why it cannot be read safely, such as
   * "over the 1 MiB concept bound" or "a symbolic link", or "not a valid concept".
   */
  heldReason?: string;
}

/** A concept file's decoded value, or a throw when it breaks the concept sidecar contract. */
function validStoredConcept(file: string, decoded: unknown): StoredConcept {
  const value = decoded as Partial<StoredConcept>;
  const directory = file.startsWith(`${structuralConceptDirectory}/`)
    ? structuralConceptDirectory
    : legacyStructuralConceptDirectory;
  if (
    value.schemaVersion !== 1 ||
    typeof value.conceptId !== "string" ||
    `${value.conceptId}.yaml` !== file.split("/").at(-1) ||
    typeof value.title !== "string" ||
    typeof value.path !== "string" ||
    (value.ownership !== "user" && value.ownership !== "lervo_generated") ||
    (value.publicationLanguage !== undefined && value.publicationLanguage !== "en") ||
    (value.publicationStatus !== undefined &&
      !["draft", "stable", "deprecated"].includes(value.publicationStatus)) ||
    (value.freshness !== undefined && !["current", "stale", "unknown"].includes(value.freshness)) ||
    (value.assurance !== undefined &&
      value.assurance !== "unreviewed" &&
      value.assurance !== "human_reviewed") ||
    !Array.isArray(value.sourceUnitVersionIds) ||
    !value.sourceUnitVersionIds.every((item) => typeof item === "string") ||
    ((directory === structuralConceptDirectory || file.split("/").length > 4) &&
      file !== shardedKnowledgeArtifactPath(directory, value.conceptId, "yaml"))
  )
    throw new Error("The concept sidecar contract is invalid.");
  return value as StoredConcept;
}

/** What a caller of `loadStoredConcepts` knows of a concept file, and learns of one it did not. */
export interface ConceptFileReads {
  /**
   * A concept file's value when the caller can vouch that the file's bytes are unchanged since that
   * value was decoded from them; such a file is validated again but not read.
   */
  known(file: string): unknown;
  /** Told of each file that was read and holds a valid concept. */
  read?(file: string, concept: StoredConcept, bytes: Buffer): void;
}

/**
 * Every concept file in both concept directories. A file that is a link, over the bound, changing,
 * or no valid concept is returned with a null value and the reason it is held, so a reader can hold
 * that one concept and go on; it is never read through a link or past the bound.
 */
export async function loadStoredConcepts(
  root: string,
  cache?: ConceptSidecarCache,
  signal?: AbortSignal,
  reads?: ConceptFileReads,
): Promise<Array<StoredValue<StoredConcept>>> {
  const inventories = await Promise.all(
    [structuralConceptDirectory, legacyStructuralConceptDirectory].map((directory) =>
      inventoryKnowledgeArtifactPaths({
        root,
        directory,
        extension: "yaml",
        maximumFiles: 20_000,
        signal,
      }),
    ),
  );
  const files = inventories.flatMap((inventory) => inventory.paths);
  const heldEntries = inventories.flatMap((inventory) =>
    inventory.held.map((item): StoredValue<StoredConcept> => ({
      file: item.path,
      value: null,
      error: `The concept registry entry is ${item.reason}.`,
      heldReason: item.reason,
    })),
  );
  const observations = await mapKnowledgeReads(
    files,
    async (file): Promise<StoredValue<StoredConcept>> => {
      const vouched = reads?.known(file);
      if (vouched !== undefined) {
        try {
          return { file, value: validStoredConcept(file, vouched) };
        } catch {
          // A kept value that no longer validates is decoded again from the file's bytes.
        }
      }
      try {
        const bytes = await readConceptRegistryFile(resolve(root, file));
        const text = bytes.toString("utf8");
        const parseAndValidate = (cached?: unknown): StoredConcept =>
          validStoredConcept(file, cached === undefined ? parse(text) : cached);
        const value = cache?.decode(file, text, parseAndValidate) ?? parseAndValidate();
        reads?.read?.(file, value, bytes);
        return { file, value };
      } catch (error) {
        return {
          file,
          value: null,
          error: error instanceof Error ? error.message : String(error),
          heldReason:
            error instanceof ConceptRegistryRefusalError ? error.reason : "not a valid concept",
        };
      }
    },
    signal,
  );
  const results: Array<StoredValue<StoredConcept>> = [...heldEntries];
  const resultIndexById = new Map<string, number>();
  for (const stored of observations) {
    const value = stored.value;
    if (value === null) {
      results.push(stored);
      continue;
    }
    const existingIndex = resultIndexById.get(value.conceptId);
    if (existingIndex === undefined) {
      resultIndexById.set(value.conceptId, results.length);
      results.push(stored);
    } else {
      const existing = results[existingIndex]!;
      const existingReviewed = existing.value?.assurance === "human_reviewed";
      const candidateReviewed = value.assurance === "human_reviewed";
      if (candidateReviewed && !existingReviewed) results[existingIndex] = stored;
    }
  }
  return results;
}

export async function loadStoredClaims(root: string): Promise<Array<StoredValue<StoredClaim>>> {
  const files = await listKnowledgeArtifactPaths({
    root,
    directory: ".lervo/knowledge/claims",
    extension: "yaml",
    maximumFiles: 20_000,
  });
  const results: Array<StoredValue<StoredClaim>> = [];
  const ids = new Set<string>();
  for (const file of files) {
    const name = file.split("/").at(-1)!;
    try {
      const value = parse(await readFile(resolve(root, file), "utf8")) as Partial<StoredClaim>;
      if (
        value.schemaVersion !== 1 ||
        typeof value.claimId !== "string" ||
        `${value.claimId}.yaml` !== name ||
        typeof value.conceptId !== "string" ||
        typeof value.statement !== "string" ||
        typeof value.statementDigest !== "string" ||
        sha256(value.statement) !== value.statementDigest ||
        !Array.isArray(value.evidenceUnitVersionIds) ||
        value.evidenceUnitVersionIds.length < 1 ||
        !value.evidenceUnitVersionIds.every((id) => typeof id === "string") ||
        value.assurance !== "human_reviewed" ||
        (value.evidenceUnitIds !== undefined &&
          (!Array.isArray(value.evidenceUnitIds) ||
            value.evidenceUnitIds.length !== value.evidenceUnitVersionIds.length ||
            !value.evidenceUnitIds.every((id) => typeof id === "string"))) ||
        value.freshness !== "current" ||
        typeof value.reviewId !== "string" ||
        (file.split("/").length > 4 &&
          file !==
            shardedKnowledgeArtifactPath(".lervo/knowledge/claims", value.claimId, "yaml")) ||
        ids.has(value.claimId)
      )
        throw new Error("The claim sidecar contract is invalid.");
      ids.add(value.claimId);
      results.push({ file, value: value as StoredClaim });
    } catch (error) {
      results.push({
        file,
        value: null,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return results;
}

export async function loadStoredRelations(
  root: string,
): Promise<Array<StoredValue<StoredRelation>>> {
  const files = await listKnowledgeArtifactPaths({
    root,
    directory: ".lervo/knowledge/relations",
    extension: "yaml",
    maximumFiles: 20_000,
  });
  const results: Array<StoredValue<StoredRelation>> = [];
  const ids = new Set<string>();
  for (const file of files) {
    const name = file.split("/").at(-1)!;
    try {
      const value = parse(await readFile(resolve(root, file), "utf8")) as Partial<StoredRelation>;
      if (
        value.schemaVersion !== 1 ||
        typeof value.relationId !== "string" ||
        `${value.relationId}.yaml` !== name ||
        value.from?.kind !== "concept" ||
        typeof value.from.id !== "string" ||
        value.to?.kind !== "concept" ||
        typeof value.to.id !== "string" ||
        !["depends_on", "constrains", "related_to", "supersedes", "contradicts"].includes(
          value.type ?? "",
        ) ||
        !Array.isArray(value.evidenceUnitVersionIds) ||
        value.evidenceUnitVersionIds.length < 1 ||
        !value.evidenceUnitVersionIds.every((id) => typeof id === "string") ||
        value.assurance !== "human_reviewed" ||
        (value.evidenceUnitIds !== undefined &&
          (!Array.isArray(value.evidenceUnitIds) ||
            value.evidenceUnitIds.length !== value.evidenceUnitVersionIds.length ||
            !value.evidenceUnitIds.every((id) => typeof id === "string"))) ||
        value.freshness !== "current" ||
        typeof value.reviewId !== "string" ||
        (file.split("/").length > 4 &&
          file !==
            shardedKnowledgeArtifactPath(".lervo/knowledge/relations", value.relationId, "yaml")) ||
        ids.has(value.relationId)
      )
        throw new Error("The relation sidecar contract is invalid.");
      ids.add(value.relationId);
      results.push({ file, value: value as StoredRelation });
    } catch (error) {
      results.push({
        file,
        value: null,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return results;
}

/** The snapshot a stored bundle was compiled from; a bundle of scheme 1 names no scheme. */
export interface StoredBundleSnapshot {
  snapshotId: string;
  scheme: unknown;
}

/**
 * Each stored structural bundle's publication snapshot, by its entry path (the index it opens
 * with): the snapshot that index was compiled from. Like the concept registry, it never follows a
 * link and reads each file within the registry's bound. A bundle directory or file that does not
 * read leaves its bundle out, so its index reads as unknown and the query still answers.
 */
export async function loadStoredBundleSnapshots(
  root: string,
): Promise<Map<string, StoredBundleSnapshot>> {
  const snapshots = new Map<string, StoredBundleSnapshot>();
  const inventory = await inventoryKnowledgeArtifactPaths({
    root,
    directory: structuralBundleDirectory,
    extension: "yaml",
    maximumFiles: 64,
  }).catch(() => ({ paths: [] as string[] }));
  for (const file of inventory.paths) {
    try {
      const bytes = await readConceptRegistryFile(resolve(root, file));
      const value = parse(bytes.toString("utf8")) as {
        entryPath?: unknown;
        sourceSnapshotId?: unknown;
        sourceSnapshotScheme?: unknown;
      };
      if (typeof value.entryPath === "string" && typeof value.sourceSnapshotId === "string")
        snapshots.set(value.entryPath, {
          snapshotId: value.sourceSnapshotId,
          scheme: value.sourceSnapshotScheme,
        });
    } catch {
      // An unreadable bundle names no snapshot.
    }
  }
  return snapshots;
}
