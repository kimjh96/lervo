// What an inspection reads of the concept registry, once for every plan and the lint. A file it
// read before is not opened while its stamp says that nothing was written to it since (ADR-1107).
import { lstatSync, type BigIntStats } from "node:fs";
import { resolve } from "node:path";

import { fileStamp, fileStampRacy } from "./file-stamp.js";
import { sha256 } from "./integrity.js";
import {
  loadStoredConcepts,
  type ConceptFileReads,
  type StoredConcept,
  type StoredValue,
} from "./store-reader.js";
import type { KeyedPreparationProjection } from "./types.js";

/**
 * Changes whenever the contract of a concept file, or the way one is decoded, does, so that no
 * concept an earlier version decoded is taken for what this one would.
 */
const CONCEPT_FILES_SCHEMA_VERSION = 1;

/** The concept registry as one reading found it, for whatever asks it again. */
export interface ConceptRegistryReading {
  concepts: Array<StoredValue<StoredConcept>>;
  /** The hash of the bytes that each concept was decoded from; a held file has none. */
  contentHashes: ReadonlyMap<string, string>;
}

/** What one concept file decoded to, under the stamp that vouches for its bytes. */
interface KeptConceptFile {
  file: string;
  stamp: string;
  contentHash: string;
  concept: StoredConcept;
}

const keyOf = ({ file, stamp }: Pick<KeptConceptFile, "file" | "stamp">): string =>
  `${stamp} ${file}`;

function keptConceptFile(value: unknown): value is KeptConceptFile {
  const record = value as Partial<KeptConceptFile> | null;
  return (
    typeof record?.file === "string" &&
    typeof record.stamp === "string" &&
    typeof record.contentHash === "string" &&
    typeof record.concept === "object" &&
    record.concept !== null
  );
}

/** The concept files that an earlier inspection decoded, and those that this one adds to them. */
export class KeptConceptFiles implements ConceptFileReads {
  private readonly previous = new Map<string, KeptConceptFile>();
  private readonly current = new Map<string, KeptConceptFile>();
  /** The stamp each file had before it was read; null where it cannot vouch for the bytes. */
  private readonly before = new Map<string, string | null>();
  private readonly hashes = new Map<string, string>();
  private changed = false;

  constructor(
    loaded: KeyedPreparationProjection | null,
    private readonly root: string,
    private readonly now: () => number,
  ) {
    const header = loaded?.header as { schemaVersion?: unknown } | null | undefined;
    if (header?.schemaVersion !== CONCEPT_FILES_SCHEMA_VERSION) return;
    for (const [, value] of loaded?.entries ?? [])
      if (keptConceptFile(value)) this.previous.set(value.file, value);
  }

  known(file: string): StoredConcept | undefined {
    const observedAt = this.now();
    const stats = this.stats(file);
    const stamp = stats === null ? null : fileStamp(stats);
    this.before.set(file, stats === null || fileStampRacy(stats, observedAt) ? null : stamp);
    const kept = this.previous.get(file);
    if (kept === undefined || kept.stamp !== stamp) return undefined;
    this.current.set(file, kept);
    this.hashes.set(file, kept.contentHash);
    return kept.concept;
  }

  read(file: string, concept: StoredConcept, bytes: Buffer): void {
    const contentHash = sha256(bytes);
    this.hashes.set(file, contentHash);
    const stamp = this.before.get(file);
    const after = this.stats(file);
    this.current.delete(file);
    // The bytes are the stamp's only if nothing was written between the two looks at the file.
    if (stamp == null || after === null || fileStamp(after) !== stamp) return;
    this.current.set(file, { file, stamp, contentHash, concept });
    this.changed = true;
  }

  contentHashes(): ReadonlyMap<string, string> {
    return this.hashes;
  }

  /** Null when what is stored is already all of it. */
  snapshot(): KeyedPreparationProjection | null {
    if (!this.changed && this.current.size === this.previous.size) return null;
    return {
      header: { schemaVersion: CONCEPT_FILES_SCHEMA_VERSION },
      entries: [...this.current.values()].map((record) => [keyOf(record), record]),
    };
  }

  private stats(file: string): BigIntStats | null {
    return lstatSync(resolve(this.root, file), { bigint: true, throwIfNoEntry: false }) ?? null;
  }
}

/** Reads the whole registry, taking what `kept` vouches for. */
export async function readConceptRegistry(
  root: string,
  kept: KeptConceptFiles,
): Promise<ConceptRegistryReading> {
  const concepts = await loadStoredConcepts(root, undefined, undefined, kept);
  return { concepts, contentHashes: kept.contentHashes() };
}

/** Reads the whole registry for one caller that keeps nothing of it. */
export async function unkeptConceptRegistry(root: string): Promise<ConceptRegistryReading> {
  return { concepts: await loadStoredConcepts(root), contentHashes: new Map() };
}
