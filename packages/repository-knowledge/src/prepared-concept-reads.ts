import { serialize } from "node:v8";

import { sha256 } from "./integrity.js";
import type { KnowledgeQueryPublication, PublicationText } from "./query-publications.js";
import type { StoredConcept, StoredValue } from "./store-reader.js";
import type { KeyedPreparationProjection } from "./types.js";

const CONCEPT_READS_SCHEMA_VERSION = 2;

/** A concept a query searches: registered by a concept file, or derived from the scan. */
export interface ReadConcept extends StoredValue<StoredConcept> {
  /**
   * Set only on a derived concept, whose `file` is its document: together they determine it, as a
   * concept file's own stamp vouches for a registered one.
   */
  stamp?: string;
}

/** The code and inputs that a kept read was decoded under; a different one keeps nothing. */
export interface ConceptReadsKey {
  build: string;
  /** The scan inputs digest, which covers the root and the publication size bound. */
  inputs: string;
}

/** How a publication's bytes are vouched for: its stamp, and whether the walk reached it. */
export interface PublicationStamp {
  stamp: string;
  /**
   * The walk reaches a file only through directories, never a link, and lists every directory on
   * the way, so a walked file's stamp alone vouches for what a safe read returns. A publication
   * outside the walk is vouched for only by the whole witness, which lists its directories.
   */
  walked: boolean;
}

/** What a publication read as, and the stamp that vouched for its bytes. */
interface KeptPublication {
  stamp: string;
  text: PublicationText;
}

/** Stamps that vouch for a file's bytes, taken before the file is read; undefined when none can. */
export interface ConceptReadStamps {
  concept(file: string): string | undefined;
  publication(path: string): PublicationStamp | undefined;
}

/**
 * What one concept file decoded to and what its publication read as, each bound to the stamp that
 * vouched for the bytes. A publication that was not read, or whose stamp vouched for nothing, is
 * null; a failed read is never kept, so the next query reads it again.
 */
export interface KeptConceptRead {
  file: string;
  stamp: string;
  concept: StoredConcept;
  publication: KeptPublication | null;
}

/** A record's key binds every stamp its value was read under, so it determines the value. */
function keyOf(record: KeptConceptRead): string {
  const { publication } = record;
  return sha256(
    serialize([record.file, record.stamp, publication === null ? null : publication.stamp]),
  );
}

function keptRecord(value: unknown): value is KeptConceptRead {
  const record = value as Partial<KeptConceptRead> | null;
  const publication = record?.publication;
  return (
    typeof record?.file === "string" &&
    typeof record.stamp === "string" &&
    typeof record.concept === "object" &&
    record.concept !== null &&
    (publication === null ||
      (typeof publication?.stamp === "string" &&
        typeof publication.text?.content === "string" &&
        typeof publication.text.contentHash === "string" &&
        typeof publication.text.byteCount === "number"))
  );
}

function headerOf(key: ConceptReadsKey) {
  return { schemaVersion: CONCEPT_READS_SCHEMA_VERSION, build: key.build, inputs: key.inputs };
}

/**
 * The kept records of a stored projection by key, or an empty map when it was stored under other
 * code or inputs. An entry that is not a record is left out. Its key is not computed again: the
 * writer keys every record with keyOf, and a shard is read only when its content digest holds.
 */
export function keptConceptReads(
  loaded: KeyedPreparationProjection | null,
  key: ConceptReadsKey,
): Map<string, KeptConceptRead> {
  const kept = new Map<string, KeptConceptRead>();
  const header = loaded?.header as Partial<ReturnType<typeof headerOf>> | null | undefined;
  if (
    header?.schemaVersion !== CONCEPT_READS_SCHEMA_VERSION ||
    header.build !== key.build ||
    header.inputs !== key.inputs
  )
    return kept;
  for (const [entryKey, value] of loaded?.entries ?? [])
    if (keptRecord(value)) kept.set(entryKey, value);
  return kept;
}

/** A stored projection with each record replaced that `replacements` names by its key. */
export function replacedConceptReads(
  kept: ReadonlyMap<string, KeptConceptRead>,
  replacements: ReadonlyMap<string, KeptConceptRead>,
  key: ConceptReadsKey,
): { projection: KeyedPreparationProjection; keys: ReadonlyMap<string, string> } {
  const keys = new Map([...replacements].map(([previous, record]) => [previous, keyOf(record)]));
  return {
    projection: {
      header: headerOf(key),
      entries: [...kept].map(([entryKey, record]) => {
        const replacement = replacements.get(entryKey);
        return replacement === undefined ? [entryKey, record] : [keys.get(entryKey)!, replacement];
      }),
    },
    keys,
  };
}

/**
 * Reuses what earlier queries read from concept files and publications whose stamps still vouch
 * for the same bytes, and keeps what this query read for the next one (pli_6dcbd9c3). Only reads
 * are reused: freshness, claims, and history are judged again by every preparation.
 */
export class PreparedConceptReads {
  private readonly previous = new Map<string, KeptConceptRead>();
  private readonly current = new Map<string, KeptConceptRead>();
  private readonly keys = new Map<string, string>();

  constructor(
    loaded: KeyedPreparationProjection | null,
    private readonly key: ConceptReadsKey,
    private readonly stamps: ConceptReadStamps,
  ) {
    for (const record of keptConceptReads(loaded, key).values())
      this.previous.set(record.file, record);
  }

  /** The value a concept file decoded to, when its stamp still vouches for the same bytes. */
  concept(file: string): StoredConcept | undefined {
    const previous = this.previous.get(file);
    const stamp = this.stamps.concept(file);
    return previous !== undefined && stamp !== undefined && previous.stamp === stamp
      ? previous.concept
      : undefined;
  }

  /**
   * A publication's earlier text, when the walk reaches it now with the stamp its bytes were read
   * under. A stamp names the file (device and inode) and its last write, so the same stamp means
   * the same bytes, whichever path or walk the earlier read took.
   */
  publication(file: string, concept: StoredConcept): PublicationText | undefined {
    const previous = this.previous.get(file)?.publication;
    if (previous == null) return undefined;
    const stamp = this.stamps.publication(concept.path);
    return stamp?.walked === true && stamp.stamp === previous.stamp ? previous.text : undefined;
  }

  /** Keeps every concept file and publication this preparation read under a vouching stamp. */
  keep(concepts: readonly ReadConcept[], publications: readonly KnowledgeQueryPublication[]): void {
    const texts = new Map(publications.map((publication) => [publication.file, publication]));
    for (const { file, stamp: derived, value: concept } of concepts) {
      const stamp = concept === null ? undefined : (derived ?? this.stamps.concept(file));
      if (concept === null || stamp === undefined) continue;
      const read = texts.get(file);
      const publicationStamp =
        read === undefined ? undefined : this.stamps.publication(concept.path);
      const record: KeptConceptRead = {
        file,
        stamp,
        concept,
        publication:
          read === undefined || publicationStamp === undefined
            ? null
            : {
                stamp: publicationStamp.stamp,
                text: {
                  content: read.content,
                  contentHash: read.contentHash,
                  byteCount: read.byteCount,
                },
              },
      };
      const recordKey = keyOf(record);
      this.current.set(recordKey, record);
      this.keys.set(file, recordKey);
    }
  }

  /** The key a concept file's read is kept under, when it was kept with its publication. */
  keyOfPublication(file: string): string | undefined {
    const recordKey = this.keys.get(file);
    return recordKey === undefined || this.current.get(recordKey)!.publication === null
      ? undefined
      : recordKey;
  }

  /** Everything kept, keyed so that an edit stores again only the shards it moved (ADR-0831). */
  snapshot(): KeyedPreparationProjection {
    return { header: headerOf(this.key), entries: [...this.current] };
  }
}
