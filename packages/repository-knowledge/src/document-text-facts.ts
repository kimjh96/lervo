import { declaredContinuationSource } from "./continuation-source-declaration.js";
import { documentFirstHeading } from "./document-concepts.js";
import {
  extractDocumentReferences,
  type DocumentReference,
  type DocumentReferenceReader,
} from "./document-references.js";
import { DOCUMENT_SINGLE_PASS_BYTES } from "./document-size-partition.js";
import { documentSizeSplittable } from "./document-size-split-layout.js";
import { leadingGeneratedFileMarker } from "./document-tool-ownership.js";
import { referenceCheckedEntrypoint, userOwnedProse } from "./entrypoint-prose.js";
import { historicalTextMarker, type HistoricalDocumentMarker } from "./historical-documents.js";
import { userRegionHash } from "./document-user-region.js";
import { sha256 } from "./integrity.js";
import type {
  RepositoryKnowledgeScan,
  RepositorySource,
  RepositorySourceUnitIdentity,
} from "./types.js";

/**
 * Everything a lint and the structural plan ask of one document's text (ADR-1081, ADR-1107). Each fact is a pure function of the
 * document's path and bytes, so facts kept under both stand in for the text.
 */
export interface DocumentTextFacts {
  /** The hash of the decoded text, which a dropped byte order mark sets apart from the bytes'. */
  readonly textHash: string;
  readonly textBytes: number;
  readonly historicalMarker: Exclude<HistoricalDocumentMarker, "archive_scope"> | null;
  /** The first top heading, which titles the document's concept; null when it has none. */
  readonly firstHeading: string | null;
  readonly references: readonly Readonly<DocumentReference>[];
  /** The references of an entrypoint's user-owned prose; null for every other document. */
  readonly proseReferences: readonly Readonly<DocumentReference>[] | null;
  readonly declaresContinuation: boolean;
  /** Whether a size split can divide it; null when it is within the single-pass bound (ADR-0653). */
  readonly sizeSplittable: boolean | null;
  /** Whether its leading bytes carry a tool's marker; null when the text does not tell. */
  readonly generatedMarker: boolean | null;
  /** The hash of the file's text outside managed blocks; null when the text does not tell. */
  readonly userRegionHash: string | null;
}

/** The facts of an included document whose text the scan admitted; null for any other source. */
export type DocumentTextFactsReader = (source: RepositorySource) => DocumentTextFacts | null;

/**
 * The scan a caller already took, for a plan that reads documents. Such a scan may leave texts
 * unread, so whoever hands one on says where their facts are, or that it holds every text
 * (`undefined`). One without the other does not type-check: a forgotten reader would otherwise show
 * only once a plan asks for a text that is not there.
 */
export type PreparedScanWithFacts =
  | { preparedScan?: undefined; documentFacts?: undefined }
  | {
      preparedScan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity> | undefined;
      documentFacts: DocumentTextFactsReader | undefined;
    };

const BYTE_ORDER_MARK = "\uFEFF";
const BYTE_ORDER_MARK_BYTES = Buffer.byteLength(BYTE_ORDER_MARK);

/** The text of the file's bytes, with the mark decoding dropped; null when the two still differ. */
function fileText(content: string, textBytes: number, byteCount: number): string | null {
  if (textBytes === byteCount) return content;
  return textBytes + BYTE_ORDER_MARK_BYTES === byteCount ? `${BYTE_ORDER_MARK}${content}` : null;
}

function once<T>(compute: () => T): () => T {
  let held: { value: T } | undefined;
  return () => (held ??= { value: compute() }).value;
}

/** Reads each fact from the text the first time it is asked for. */
export function documentTextFacts(
  document: { path: string; content: string; byteCount: number },
  referencesOf: DocumentReferenceReader = extractDocumentReferences,
): DocumentTextFacts {
  const { path, content } = document;
  const textHash = once(() => sha256(content));
  const textBytes = once(() => Buffer.byteLength(content));
  const historicalMarker = once(() => historicalTextMarker(content));
  const firstHeading = once(() => documentFirstHeading(content));
  const references = once(() => referencesOf({ path, content }));
  const proseReferences = once(() =>
    referenceCheckedEntrypoint(path)
      ? referencesOf({ path, content: userOwnedProse(content) })
      : null,
  );
  const declaresContinuation = once(() => declaredContinuationSource(path, content) !== null);
  const sizeSplittable = once(() =>
    textBytes() > DOCUMENT_SINGLE_PASS_BYTES ? documentSizeSplittable(content) : null,
  );
  const file = once(() => fileText(content, textBytes(), document.byteCount));
  const generatedMarker = once(() => {
    const text = file();
    return text === null ? null : leadingGeneratedFileMarker(text);
  });
  const userRegion = once(() => {
    const text = file();
    return text === null ? null : userRegionHash(text);
  });
  return {
    get textHash() {
      return textHash();
    },
    get textBytes() {
      return textBytes();
    },
    get historicalMarker() {
      return historicalMarker();
    },
    get firstHeading() {
      return firstHeading();
    },
    get references() {
      return references();
    },
    get proseReferences() {
      return proseReferences();
    },
    get declaresContinuation() {
      return declaresContinuation();
    },
    get sizeSplittable() {
      return sizeSplittable();
    },
    get generatedMarker() {
      return generatedMarker();
    },
    get userRegionHash() {
      return userRegion();
    },
  };
}

/** Reads the facts of each source from the text its scan holds, at most once for each. */
export function heldTextFactsReader(
  referencesOf?: DocumentReferenceReader,
): DocumentTextFactsReader {
  const read = new WeakMap<RepositorySource, DocumentTextFacts>();
  return (source) => {
    if (source.status !== "included" || source.content === undefined) return null;
    let facts = read.get(source);
    if (facts === undefined) {
      facts = documentTextFacts({ ...source, content: source.content }, referencesOf);
      read.set(source, facts);
    }
    return facts;
  };
}
