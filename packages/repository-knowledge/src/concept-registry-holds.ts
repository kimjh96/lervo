import { basename, resolve } from "node:path";

import { inOneOrder } from "@lervo/name-order-contract";

import {
  ConceptRegistryRefusalError,
  conceptDocumentPathInHead,
  conceptRegistryFileHash,
} from "./concept-registry-read.js";
import { documentConceptId } from "./document-concepts.js";
import { sha256 } from "./integrity.js";
import type { StoredConcept, StoredValue } from "./store-reader.js";
import { RepositoryKnowledgeError } from "./types.js";

/**
 * One concept file the registry held instead of reading (owner rule rule_71ba2fb3: never a silent
 * pass). It holds only its own document's operations and its own part of the registry digest; the
 * rest of a plan goes on, and the plan names the file and reason.
 */
export interface HeldConceptRegistryItem {
  /** Repository-relative path of the concept file. */
  file: string;
  /** The concept ID its file name carries. */
  conceptId: string;
  /** The document the concept is of, from the head of its file; null when that cannot be read. */
  documentPath: string | null;
  reason: string;
}

/** One concept file's part of the registry digest: its exact bytes, or the reason it is held. */
export type ConceptRegistryMaterial =
  { file: string; contentHash: string } | { file: string; heldReason: string };

/** The held concepts among `stored`, each with the document its head names when it can. */
export async function heldConceptRegistryItems(
  root: string,
  stored: ReadonlyArray<StoredValue<StoredConcept>>,
): Promise<HeldConceptRegistryItem[]> {
  const held = stored.filter((item) => item.value === null);
  const items = await Promise.all(
    held.map(async (item) => ({
      file: item.file,
      conceptId: basename(item.file, ".yaml"),
      documentPath: await conceptDocumentPathInHead(resolve(root, item.file)).catch(() => null),
      reason: item.heldReason ?? "not a valid concept",
    })),
  );
  return items.sort((left, right) => inOneOrder(left.file, right.file));
}

/** The hash of the materials' canonical JSON: each is written with its keys in canonical order. */
function registryDigestOf(materials: readonly ConceptRegistryMaterial[]): string {
  return sha256(
    JSON.stringify(
      materials.map((material) =>
        "contentHash" in material
          ? { contentHash: material.contentHash, file: material.file }
          : { file: material.file, heldReason: material.heldReason },
      ),
    ),
  );
}

/**
 * The registry digest over every concept file's exact bytes in path order. A held concept, or one
 * that turns unreadable while it is hashed, binds its reason in its place, so the digest still
 * changes when that file changes or becomes readable.
 */
export async function conceptRegistryDigest(
  root: string,
  stored: ReadonlyArray<StoredValue<StoredConcept>>,
  /** The hash of each file whose bytes the caller read already; every other file is read here. */
  contentHashes: ReadonlyMap<string, string> = new Map(),
): Promise<{ digest: string; materials: ConceptRegistryMaterial[] }> {
  const materials = await Promise.all(
    stored.map(async (item): Promise<ConceptRegistryMaterial> => {
      if (item.value === null)
        return { file: item.file, heldReason: item.heldReason ?? "not a valid concept" };
      try {
        return {
          file: item.file,
          contentHash:
            contentHashes.get(item.file) ??
            (await conceptRegistryFileHash(resolve(root, item.file))),
        };
      } catch (error) {
        if (error instanceof ConceptRegistryRefusalError)
          return { file: item.file, heldReason: error.reason };
        throw error;
      }
    }),
  );
  materials.sort((left, right) => inOneOrder(left.file, right.file));
  return { digest: registryDigestOf(materials), materials };
}

/**
 * The registry digest before a structure operation and after its concept writes: each write
 * replaces its file's part, and a held file not written keeps its held reason.
 */
export async function conceptRegistryDigests(
  root: string,
  stored: ReadonlyArray<StoredValue<StoredConcept>>,
  conceptWrites: ReadonlyArray<{ path: string; desiredHash: string }>,
  contentHashes?: ReadonlyMap<string, string>,
): Promise<{ registryDigest: string; afterRegistryDigest: string }> {
  const before = await conceptRegistryDigest(root, stored, contentHashes);
  const after = new Map(before.materials.map((material) => [material.file, material]));
  for (const write of conceptWrites)
    after.set(write.path, { file: write.path, contentHash: write.desiredHash });
  const afterMaterials = [...after.values()].sort((left, right) =>
    inOneOrder(left.file, right.file),
  );
  return {
    registryDigest: before.digest,
    afterRegistryDigest: registryDigestOf(afterMaterials),
  };
}

/**
 * The held concept files a structural recompile must leave alone: it neither reads, writes, nor
 * deletes them, and its manifest keeps the hash it last recorded for each, so a held file is never
 * rebuilt from bytes Lervo did not read safely nor recorded as bytes Lervo did not write.
 */
export function heldConceptFiles(held: ReadonlyArray<HeldConceptRegistryItem>): Set<string> {
  return new Set(held.map((item) => item.file));
}

/**
 * The held concept that may be the concept of one document: the one whose file name is the
 * document's derived concept ID, or whose head names the document's path.
 */
export function heldConceptOfDocument(
  held: ReadonlyArray<HeldConceptRegistryItem>,
  document: { projectId: string; sourceId: string; path: string },
): HeldConceptRegistryItem | undefined {
  const conceptId = documentConceptId(document.projectId, document.sourceId);
  return held.find((item) => item.conceptId === conceptId || item.documentPath === document.path);
}

/**
 * Refuses one structure operation whose own document has a held concept, naming the file and
 * reason. A held concept of any other document does not stop it.
 */
export function assertDocumentConceptsReadable(
  held: ReadonlyArray<HeldConceptRegistryItem>,
  documents: ReadonlyArray<{ projectId: string; sourceId: string; path: string }>,
  action: string,
): void {
  for (const document of documents) {
    const item = heldConceptOfDocument(held, document);
    if (item !== undefined)
      throw new RepositoryKnowledgeError(
        "knowledge_reconciliation_conflict",
        `${action} ${document.path} is held: its concept ${basename(item.file)} is ${item.reason}.`,
      );
  }
}
