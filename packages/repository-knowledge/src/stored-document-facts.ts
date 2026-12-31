import { documentPath } from "./document-layout-snapshot.js";
import type { DocumentReference, DocumentReferenceKind } from "./document-references.js";
import {
  heldTextFactsReader,
  type DocumentTextFacts,
  type DocumentTextFactsReader,
} from "./document-text-facts.js";
import type { KeyedPreparationProjection, RepositorySource } from "./types.js";

/**
 * Changes whenever a fact of `DocumentTextFacts`, the code that reads one, or the packed shape
 * changes, so facts an earlier version read never load.
 */
const DOCUMENT_FACTS_SCHEMA_VERSION = 2;

type PackedReference = [
  kind: DocumentReferenceKind,
  target: string,
  line: number,
  symbol: string | null,
  weak: boolean,
  fromRoot: boolean,
];

type PackedFacts = [
  textHash: string,
  textBytes: number,
  historicalMarker: DocumentTextFacts["historicalMarker"],
  references: PackedReference[],
  proseReferences: PackedReference[] | null,
  declaresContinuation: boolean,
  sizeSplittable: boolean | null,
  generatedMarker: boolean | null,
  userRegionHash: string | null,
  firstHeading: string | null,
];

const referenceKinds = new Set<unknown>([
  "markdown_link",
  "code_path",
  "code_symbol",
  "fence_path",
] satisfies DocumentReferenceKind[]);
const historicalMarkers = new Set<unknown>([
  null,
  "front_matter",
  "banner",
  "status_line",
] satisfies DocumentTextFacts["historicalMarker"][]);

const contentHash = (value: unknown): boolean =>
  typeof value === "string" && /^sha256:[a-f0-9]{64}$/u.test(value);
const byteCount = (value: unknown): boolean =>
  Number.isSafeInteger(value) && (value as number) >= 0;
const optionalBoolean = (value: unknown): boolean => value === null || typeof value === "boolean";

function validReferences(value: unknown): value is PackedReference[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item: unknown) =>
        Array.isArray(item) &&
        item.length === 6 &&
        referenceKinds.has(item[0]) &&
        typeof item[1] === "string" &&
        byteCount(item[2]) &&
        (item[3] === null || typeof item[3] === "string") &&
        typeof item[4] === "boolean" &&
        typeof item[5] === "boolean",
    )
  );
}

function validFacts(value: unknown): value is PackedFacts {
  return (
    Array.isArray(value) &&
    value.length === 10 &&
    contentHash(value[0]) &&
    byteCount(value[1]) &&
    historicalMarkers.has(value[2]) &&
    validReferences(value[3]) &&
    (value[4] === null || validReferences(value[4])) &&
    typeof value[5] === "boolean" &&
    optionalBoolean(value[6]) &&
    optionalBoolean(value[7]) &&
    (value[8] === null || contentHash(value[8])) &&
    (value[9] === null || typeof value[9] === "string")
  );
}

function packReferences(references: DocumentTextFacts["references"]): PackedReference[] {
  return references.map(({ kind, target, line, symbol, weak, fromRoot }) => [
    kind,
    target,
    line,
    symbol ?? null,
    weak === true,
    fromRoot === true,
  ]);
}

function unpackReferences(packed: readonly PackedReference[]): DocumentReference[] {
  return packed.map(([kind, target, line, symbol, weak, fromRoot]) => ({
    kind,
    target,
    line,
    ...(symbol === null ? {} : { symbol }),
    ...(weak ? { weak: true as const } : {}),
    ...(fromRoot ? { fromRoot: true as const } : {}),
  }));
}

function packFacts(facts: DocumentTextFacts): PackedFacts {
  return [
    facts.textHash,
    facts.textBytes,
    facts.historicalMarker,
    packReferences(facts.references),
    facts.proseReferences === null ? null : packReferences(facts.proseReferences),
    facts.declaresContinuation,
    facts.sizeSplittable,
    facts.generatedMarker,
    facts.userRegionHash,
    facts.firstHeading,
  ];
}

function unpackFacts(packed: PackedFacts): DocumentTextFacts {
  return {
    textHash: packed[0],
    textBytes: packed[1],
    historicalMarker: packed[2],
    references: unpackReferences(packed[3]),
    proseReferences: packed[4] === null ? null : unpackReferences(packed[4]),
    declaresContinuation: packed[5],
    sizeSplittable: packed[6],
    generatedMarker: packed[7],
    userRegionHash: packed[8],
    firstHeading: packed[9],
  };
}

/** A path and the hash of its bytes: they decide every fact, so an entry is never out of date. */
function entryKey(path: string, contentHash: string): string {
  return `${path}\0${contentHash}`;
}

/** An included document whose text the scan holds, or left on disk because it did not change. */
function admittedDocument(
  source: RepositorySource,
): source is RepositorySource & { contentHash: string } {
  return (
    source.status === "included" &&
    source.contentHash !== null &&
    documentPath.test(source.path) &&
    (source.content !== undefined || source.contentRetention === "deferred")
  );
}

/**
 * The facts earlier lints read from each document (ADR-1081). A document whose path and bytes were
 * read before is judged by its kept facts, and its text is not read. `needsText` tells the scan
 * which documents have none, so it reads those texts with its own checks and retries.
 */
export class StoredDocumentFacts {
  private readonly loaded = new Map<string, PackedFacts>();
  private readonly intact: boolean;

  constructor(projection: KeyedPreparationProjection | null) {
    const header = projection?.header as { schemaVersion?: unknown } | null | undefined;
    this.intact = header?.schemaVersion === DOCUMENT_FACTS_SCHEMA_VERSION;
    if (!this.intact) return;
    // An entry that is not valid is left out alone: its document is read again.
    for (const [key, value] of projection!.entries)
      if (validFacts(value)) this.loaded.set(key, value);
  }

  needsText(path: string, contentHash: string): boolean {
    return documentPath.test(path) && !this.loaded.has(entryKey(path, contentHash));
  }

  /**
   * The facts of every document of one finished scan, and what to store for the next lint: exactly
   * those documents, or null when that is what was loaded.
   */
  settle(sources: readonly RepositorySource[]): {
    factsOf: DocumentTextFactsReader;
    snapshot: KeyedPreparationProjection | null;
  } {
    const readHeld = heldTextFactsReader();
    const entries = new Map<string, PackedFacts>();
    // Every plan asks of each source the scan holds, so those are found without a key of text.
    const facts = new Map<RepositorySource, DocumentTextFacts>();
    /** For a source that a plan made anew: the same path and bytes have the same facts. */
    let byKey: Map<string, DocumentTextFacts> | undefined;
    const sameDocument = (source: RepositorySource): DocumentTextFacts | undefined => {
      if (source.contentHash === null) return undefined;
      byKey ??= new Map(
        [...facts].map(([known, value]) => [entryKey(known.path, known.contentHash!), value]),
      );
      return byKey.get(entryKey(source.path, source.contentHash));
    };
    let learned = false;
    for (const source of sources) {
      if (!admittedDocument(source)) continue;
      const key = entryKey(source.path, source.contentHash);
      let packed = this.loaded.get(key);
      if (packed === undefined) {
        const held = readHeld(source);
        if (held === null)
          throw new Error(`The scan left ${source.path} unread, and no facts are kept for it.`);
        packed = packFacts(held);
        learned = true;
      }
      entries.set(key, packed);
      facts.set(source, unpackFacts(packed));
    }
    const unchanged = this.intact && !learned && entries.size === this.loaded.size;
    return {
      factsOf: (source) =>
        source.contentHash === null
          ? null
          : (facts.get(source) ?? sameDocument(source) ?? readHeld(source)),
      snapshot: unchanged
        ? null
        : {
            header: { schemaVersion: DOCUMENT_FACTS_SCHEMA_VERSION },
            entries: [...entries],
          },
    };
  }
}
