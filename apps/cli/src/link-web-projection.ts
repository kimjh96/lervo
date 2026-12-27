import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";

import { loadDecisionTaxonomy } from "@lervo/project";
import {
  archiveScopes,
  buildDocumentLinkWeb,
  GOVERNING_INDEX_RULE_VERSION,
  governingIndexFromRelationWeb,
  missingAmendmentBacklinks,
  refreshRelationWeb,
  repositoryRecordRoots,
  repositoryScanPriority,
  repositoryTrackedFiles,
  type DocumentLinkWeb,
} from "@lervo/repository-knowledge";

import { readPrivateStateView, writePrivateStateView } from "./private-state-file.js";
import { governingIndexSettled, writeGoverningIndex } from "./turn-governance.js";

const STATE = "link-web.json";
const MAXIMUM_STATE_BYTES = 256 * 1024;
const SAMPLE = 16;
const MAXIMUM_DOCUMENT_BYTES = 1024 * 1024;
const REOBSERVE_MS = 60 * 60_000;

export interface LinkWebSummary {
  /** 2: missing back-links come from the relation web; version 1 is rebuilt, never read. */
  schemaVersion: 2;
  observedAt: string;
  /** Digest of tracked Markdown paths, sizes, and modification times; unchanged means reusable. */
  inputDigest: string;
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
  broken: { path: string; line: number; target: string }[];
  orphans: string[];
  missingBacklinks: { path: string; target: string }[];
}

/** Tracked and untracked, not ignored, files; private state is excluded. */
/** Publication indexes and root entrypoints are reached from outside the document tree. */
function needsInboundLink(path: string, canonical: boolean): boolean {
  return canonical && path.includes("/") && !/(^|\/)(README|index)\.mdx?$/iu.test(path);
}

/** The repository's current Markdown, the files that resolve links, and the layout taxonomy. */
export interface LinkWebInput {
  files: readonly string[];
  documents: readonly { path: string; content: string }[];
  taxonomy: Awaited<ReturnType<typeof loadDecisionTaxonomy>>;
  /** The folders whose documents are records, so none of them governs (ADR-1023). */
  recordRoots: readonly string[];
  /** Content and every link target path decide the web, so both bind reuse. */
  inputDigest: string;
}

/** Reads the link web's input without writing anything. */
export async function readLinkWebInput(root: string): Promise<LinkWebInput> {
  const files = await repositoryTrackedFiles(root);
  // Lervo-generated outputs under .lervo are projections, not repository knowledge.
  const markdown = files
    .filter((path) => /\.mdx?$/iu.test(path) && !path.startsWith(".lervo/"))
    .sort();
  const stats = await Promise.all(
    markdown.map((path) =>
      stat(resolve(root, path)).then(
        (value) => ({ path, size: value.size, file: value.isFile() }),
        () => null,
      ),
    ),
  );
  const present = stats.filter(
    (entry): entry is NonNullable<typeof entry> =>
      entry !== null && entry.file && entry.size <= MAXIMUM_DOCUMENT_BYTES,
  );
  const documents = await Promise.all(
    present.map(async (entry) => ({
      path: entry.path,
      content: await readFile(resolve(root, entry.path), "utf8"),
    })),
  );
  const digest = createHash("sha256");
  for (const document of documents)
    digest.update(
      `${document.path}\0${createHash("sha256").update(document.content).digest("hex")}\n`,
    );
  digest.update(files.join("\0"));
  // The layout taxonomy decides canonical and archive scopes, so it binds reuse too.
  const taxonomy = await loadDecisionTaxonomy(root);
  digest.update(`\0${JSON.stringify(taxonomy)}`);
  // So do the record roots and the rule that says which documents govern.
  const recordRoots = await repositoryRecordRoots(root, taxonomy);
  digest.update(`\0${JSON.stringify([GOVERNING_INDEX_RULE_VERSION, recordRoots])}`);
  return { files, documents, taxonomy, recordRoots, inputDigest: `sha256:${digest.digest("hex")}` };
}

/** ADR-0551: the deterministic link web over the input; the one place it is built. */
export function linkWebOf(input: LinkWebInput): DocumentLinkWeb {
  const trackedPaths = new Set<string>();
  for (const path of input.files) {
    trackedPaths.add(path);
    const segments = path.split("/");
    for (let index = 1; index < segments.length; index += 1)
      trackedPaths.add(segments.slice(0, index).join("/"));
  }
  return buildDocumentLinkWeb({
    documents: input.documents,
    trackedPaths,
    canonical: (path) =>
      needsInboundLink(
        path,
        repositoryScanPriority(path, input.taxonomy) === "canonical_documents",
      ),
    archiveScopes: archiveScopes(input.taxonomy),
  });
}

/**
 * ADR-0551: rebuilds the link web only when tracked Markdown changed, off the prompt path.
 * Untracked but not ignored Markdown counts, so a new document is linked before it is committed.
 */
export async function refreshLinkWeb(root: string, now: Date): Promise<LinkWebSummary> {
  const input = await readLinkWebInput(root);
  const { inputDigest } = input;
  const previous = await readLinkWeb(root);
  if (previous?.inputDigest === inputDigest && (await governingIndexSettled(root))) {
    // Unchanged input is re-observed, so an idle repository's measure does not expire.
    if (now.getTime() - Date.parse(previous.observedAt) < REOBSERVE_MS) return previous;
    const reobserved = { ...previous, observedAt: now.toISOString() };
    await writePrivateStateView(root, STATE, reobserved, MAXIMUM_STATE_BYTES);
    return reobserved;
  }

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
            governingIndexFromRelationWeb(relation.web, input.recordRoots),
          )
        ).tooLargeBytes
      : null;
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
