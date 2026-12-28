import { createHash } from "node:crypto";

import { loadDecisionTaxonomy } from "@lervo/project";
import {
  archiveScopes,
  buildDocumentLinkWeb,
  GOVERNING_INDEX_RULE_VERSION,
  governingIndexFromRelationWeb,
  keepDocumentLinks,
  linksOfDocuments,
  lookAtDocuments,
  missingAmendmentBacklinks,
  readDocumentLinks,
  refreshRelationWeb,
  RELATION_WEB_EXTRACTOR_VERSION,
  repositoryRecordRoots,
  repositoryScanPriority,
  type DocumentLinkReadings,
  type DocumentLinkWeb,
  type DocumentLook,
} from "@lervo/repository-knowledge";

import { readPrivateStateView, writePrivateStateView } from "./private-state-file.js";
import { governingIndexSettled, writeGoverningIndex } from "./turn-governance.js";

const STATE = "link-web.json";
const MAXIMUM_STATE_BYTES = 256 * 1024;
const SAMPLE = 16;
const REOBSERVE_MS = 60 * 60_000;
/** The rules that say what a document names and which ones govern. */
const RULE_VERSIONS = [RELATION_WEB_EXTRACTOR_VERSION, GOVERNING_INDEX_RULE_VERSION] as const;

export interface LinkWebSummary {
  /** 2: missing back-links come from the relation web; version 1 is rebuilt, never read. */
  schemaVersion: 2;
  observedAt: string;
  /** Digest of what decides the summary (`readLinkWebInput`); unchanged means reusable. */
  inputDigest: string;
  /**
   * The same digest from the files' stamps instead of their text. A look with an equal one reads
   * nothing stored. Absent when a stamp could not vouch for the text, or the links were not kept.
   */
  lookDigest?: string;
  /**
   * Digest of the repository snapshot a look with the same `lookDigest` followed, and of the rules.
   * While it holds, no file is listed or looked at. Absent until such a look.
   */
  snapshotDigest?: string;
  documentCount: number;
  linkCount: number;
  brokenCount: number;
  orphanCount: number;
  /** Null when the relation web could not be refreshed: unknown, never zero. */
  missingBacklinkCount: number | null;
  /** Documents whose links reached the extraction bound; counts may be low. */
  truncatedCount?: number;
  /** The size of a governing index over its bound; absent when the index was kept. */
  governingIndexTooLargeBytes?: number;
  /** Why the documents read this time are read again next time; absent when their links were kept. */
  linksNotKept?: string;
  broken: { path: string; line: number; target: string }[];
  orphans: string[];
  missingBacklinks: { path: string; target: string }[];
}

/** Publication indexes and root entrypoints are reached from outside the document tree. */
function needsInboundLink(path: string, canonical: boolean): boolean {
  return canonical && path.includes("/") && !/(^|\/)(README|index)\.mdx?$/iu.test(path);
}

/** What decides the link web, as far as the files' stats and the layout tell. */
export interface LinkWebLook {
  documents: DocumentLook;
  taxonomy: Awaited<ReturnType<typeof loadDecisionTaxonomy>>;
  /** The folders whose documents are records, so none of them governs (ADR-1023). */
  recordRoots: readonly string[];
}

/** The links of the repository's current Markdown, and the layout that says how they count. */
export interface LinkWebInput {
  look: LinkWebLook;
  readings: DocumentLinkReadings;
  inputDigest: string;
  /** What `lookDigest` is until a document is written; undefined when a stamp cannot say. */
  lookDigest: string | undefined;
}

export async function lookAtLinkWeb(root: string): Promise<LinkWebLook> {
  const documents = await lookAtDocuments(root);
  const taxonomy = await loadDecisionTaxonomy(root);
  return { documents, taxonomy, recordRoots: await repositoryRecordRoots(root, taxonomy) };
}

/**
 * Binds the reuse of a summary to all that decides it: the documents, by the digest given, every
 * path a link can name, the layout that says which documents are canonical, archived, or records,
 * and the rules that say what a document names and which ones govern.
 */
function digestOf(look: LinkWebLook, documents: string): string {
  const { taxonomy, recordRoots } = look;
  const rules = [...RULE_VERSIONS, recordRoots];
  const digest = createHash("sha256")
    .update(`${documents}\0${look.documents.files.join("\0")}`)
    .update(`\0${JSON.stringify(taxonomy)}\0${JSON.stringify(rules)}`);
  return `sha256:${digest.digest("hex")}`;
}

/**
 * Reads the link web's input without writing anything. Only the text of a document written since
 * its links were kept is read. `beganAt` is a time no later than the look.
 */
export async function readLinkWebInput(look: LinkWebLook, beganAt: Date): Promise<LinkWebInput> {
  const readings = await readDocumentLinks(look.documents, beganAt);
  const contents = createHash("sha256");
  for (const [path, { contentHash }] of readings.documents)
    contents.update(`${path}\0${contentHash}\n`);
  return {
    look,
    readings,
    inputDigest: digestOf(look, contents.digest("hex")),
    lookDigest: readings.stampDigest === null ? undefined : digestOf(look, readings.stampDigest),
  };
}

/** ADR-0551: the deterministic link web over the input; the one place it is built. */
export function linkWebOf(input: LinkWebInput): DocumentLinkWeb {
  const trackedPaths = new Set<string>();
  for (const path of input.look.documents.files) {
    trackedPaths.add(path);
    const segments = path.split("/");
    for (let index = 1; index < segments.length; index += 1)
      trackedPaths.add(segments.slice(0, index).join("/"));
  }
  return buildDocumentLinkWeb({
    documents: linksOfDocuments(input.readings),
    trackedPaths,
    canonical: (path) =>
      needsInboundLink(
        path,
        repositoryScanPriority(path, input.look.taxonomy) === "canonical_documents",
      ),
    archiveScopes: archiveScopes(input.look.taxonomy),
  });
}

/** The snapshot holds every file's content but not the rules, which a release can change. */
const snapshotDigestOf = (repositoryRevision: string) =>
  `sha256:${createHash("sha256")
    .update(JSON.stringify([repositoryRevision, ...RULE_VERSIONS]))
    .digest("hex")}`;

/** What a summary keeps so that the next call can stop early, or why it cannot. */
type KeptLook = Pick<LinkWebSummary, "lookDigest" | "linksNotKept" | "snapshotDigest">;

// Unchanged input is re-observed, so an idle repository's measure does not expire.
const expiring = (previous: LinkWebSummary, now: Date) =>
  now.getTime() - Date.parse(previous.observedAt) >= REOBSERVE_MS;

/** The previous summary for unchanged input, written again only when it says something new. */
async function reuseLinkWeb(
  root: string,
  previous: LinkWebSummary,
  kept: KeptLook,
  now: Date,
): Promise<LinkWebSummary> {
  const { lookDigest, linksNotKept, snapshotDigest, ...summary } = previous;
  const observeAgain = expiring(previous, now);
  if (
    !observeAgain &&
    lookDigest === kept.lookDigest &&
    linksNotKept === kept.linksNotKept &&
    snapshotDigest === kept.snapshotDigest
  )
    return previous;
  const next = { ...summary, ...kept, ...(observeAgain ? { observedAt: now.toISOString() } : {}) };
  await writePrivateStateView(root, STATE, next, MAXIMUM_STATE_BYTES);
  return next;
}

/** What a summary says of the documents read for it, once their links are kept or could not be. */
function keepLinks(root: string, { readings, lookDigest }: LinkWebInput): KeptLook {
  // Nothing read leaves nothing to keep. A file written again with the same bytes gets its new
  // stamp here, or every look would read it.
  const linksNotKept = readings.read.size === 0 ? null : keepDocumentLinks(root, readings);
  if (linksNotKept !== null) return { linksNotKept };
  return lookDigest === undefined ? {} : { lookDigest };
}

/**
 * ADR-0551: rebuilds the link web only when tracked Markdown changed, off the prompt path.
 * Untracked but not ignored Markdown counts, so a new document is linked before it is committed.
 * `now` is a time no later than this call.
 *
 * `repositoryRevision` is the revision of a repository snapshot the caller took just before. As for
 * the layout plan (ADR-0601), an unchanged one ends the call for up to an hour; then the files are looked
 * at again, for what a snapshot leaves out. Its digest is kept only by a look that finds nothing written
 * since the one before, so a file written between the snapshot and the look is not taken for part of
 * that revision.
 */
export async function refreshLinkWeb(
  root: string,
  now: Date,
  repositoryRevision?: string,
): Promise<LinkWebSummary> {
  const previous = await readLinkWeb(root);
  const reusable = previous !== null && (await governingIndexSettled(root));
  const snapshot =
    repositoryRevision === undefined
      ? {}
      : { snapshotDigest: snapshotDigestOf(repositoryRevision) };
  if (
    reusable &&
    snapshot.snapshotDigest !== undefined &&
    previous.snapshotDigest === snapshot.snapshotDigest &&
    !expiring(previous, now)
  )
    return previous;
  const look = await lookAtLinkWeb(root);
  const lookDigest = digestOf(look, look.documents.stampDigest);
  if (reusable && previous.lookDigest === lookDigest)
    return reuseLinkWeb(root, previous, { lookDigest, ...snapshot }, now);
  const input = await readLinkWebInput(look, now);
  const { inputDigest } = input;
  if (reusable && previous.inputDigest === inputDigest)
    return reuseLinkWeb(root, previous, keepLinks(root, input), now);

  // ADR-0552, roadmap item 8: the governing index the Stop check reads is a view of the relation
  // web, refreshed here from the same documents. A web that cannot be refreshed keeps the last
  // index, so the next changed input tries again.
  const relation = await refreshRelationWeb(root, { commands: "stored", now });
  // An index over its bound is said in the summary; the link counts do not depend on it.
  const tooLargeBytes =
    relation.status === "current"
      ? (
          await writeGoverningIndex(
            root,
            governingIndexFromRelationWeb(relation.web, input.look.recordRoots),
          )
        ).tooLargeBytes
      : null;
  // Kept after the refresh, which makes the store when there was none.
  const kept =
    relation.status === "current" ? keepLinks(root, input) : { linksNotKept: relation.message };
  const web = linkWebOf(input);
  const missingBacklinks =
    relation.status === "current" ? missingAmendmentBacklinks(relation.web) : null;
  const summary: LinkWebSummary = {
    schemaVersion: 2,
    observedAt: now.toISOString(),
    // A governing index left behind by a failed web refresh must not look current: without the
    // digest the next call rebuilds instead of reusing.
    inputDigest: relation.status === "current" ? inputDigest : "sha256:unrecorded",
    documentCount: web.documentCount,
    linkCount: web.linkCount,
    brokenCount: web.broken.length,
    orphanCount: web.orphans.length,
    missingBacklinkCount: missingBacklinks?.length ?? null,
    truncatedCount: web.truncated.length,
    ...(tooLargeBytes === null ? {} : { governingIndexTooLargeBytes: tooLargeBytes }),
    ...kept,
    broken: web.broken.slice(0, SAMPLE),
    orphans: web.orphans.slice(0, SAMPLE),
    missingBacklinks: missingBacklinks?.slice(0, SAMPLE) ?? [],
  };
  await writePrivateStateView(root, STATE, summary, MAXIMUM_STATE_BYTES);
  return summary;
}

export async function readLinkWeb(root: string): Promise<LinkWebSummary | null> {
  const value = (await readPrivateStateView(
    root,
    STATE,
    MAXIMUM_STATE_BYTES,
  )) as LinkWebSummary | null;
  const count = (item: unknown) => Number.isSafeInteger(item) && (item as number) >= 0;
  return value?.schemaVersion === 2 &&
    typeof value.inputDigest === "string" &&
    Number.isFinite(Date.parse(value.observedAt)) &&
    [value.documentCount, value.linkCount, value.brokenCount, value.orphanCount].every(count) &&
    (value.missingBacklinkCount === null || count(value.missingBacklinkCount)) &&
    Array.isArray(value.broken) &&
    Array.isArray(value.orphans) &&
    Array.isArray(value.missingBacklinks)
    ? value
    : null;
}
