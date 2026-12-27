import { createHash } from "node:crypto";
import type { BigIntStats, Dirent } from "node:fs";
import { readFile } from "node:fs/promises";

import { defaultDecisionTaxonomy, type DecisionTaxonomy } from "@lervo/project";
import { hashSkillPackage } from "@lervo/skills";

import { loadDocumentLayoutContract } from "./document-layout-contract.js";
import { fileStamp, fileStampRacy } from "./file-stamp.js";
import { isIgnorableFilesystemMetadata, isNestedGitWorkingTree } from "./filesystem-metadata.js";
import type { GitIgnoredPaths } from "./git-ignored-paths.js";
import type { GitRevisionObservation } from "./git-revision-source.js";
import { canonicalJson, sha256 } from "./integrity.js";
import { compileKnowledgeScannerExclusion } from "./knowledge-intake-policy.js";
import type { RepositoryScanObservations } from "./scan-observations.js";
import { loadDocumentMoveLineages } from "./source-lineage.js";
import type { RepositoryKnowledgePolicy } from "./types.js";

/**
 * Racy files read at once: enough that a repository just written, whose every file is racy, does
 * not wait for one read after another, and few enough to bound the open files and bytes held.
 */
const RACY_READS_AT_ONCE = 64;

interface FileStamp {
  absolute: string;
  stamp: string;
  /** Verified by its bytes against the scan's content hash, not by its stat. */
  racy: boolean;
}

/**
 * ADR-0582: everything one repository scan read, in a form that is cheap to observe again. Equal
 * observations mean a fresh scan with the same inputs would read the same bytes and decide the
 * same admissions, so the scan it describes can stand in for that fresh scan.
 */
export interface RepositoryScanFingerprint {
  root: string;
  projectId: string;
  /** Paths the walk can reach; Git ignore changes elsewhere cannot change the scan. */
  walkable: (path: string) => boolean;
  revision: string;
  ignored: string;
  lineages: string;
  taxonomy: string;
  /** Directory listings by absolute path: names and entry types. */
  directories: Map<string, string>;
  nestedWorkingTrees: string[];
  files: Map<string, FileStamp>;
  /**
   * Project skill package hashes by absolute directory. A package hash covers files the walk
   * skips, such as Git-ignored, excluded, or `.DS_Store` files, so it is observed by hashing.
   */
  skillPackages: Map<string, string>;
}

/** A directory listing as the walk reads it: names and entry types, without filesystem metadata. */
export function listingDigest(entries: readonly Dirent[]): string {
  const hash = createHash("sha256");
  // The walk never reads filesystem metadata such as `.DS_Store`, so it never invalidates a scan.
  const read = entries.filter((entry) => !isIgnorableFilesystemMetadata(entry));
  for (const entry of read.sort((left, right) => (left.name < right.name ? -1 : 1))) {
    const type = entry.isDirectory()
      ? "d"
      : entry.isFile()
        ? "f"
        : entry.isSymbolicLink()
          ? "l"
          : "o";
    hash.update(`${type}${entry.name}\0`);
  }
  return hash.digest("hex");
}

type DocumentMoveLineages = Awaited<ReturnType<typeof loadDocumentMoveLineages>>;

function lineagesDigest(lineages: DocumentMoveLineages): string {
  return sha256(
    canonicalJson({
      identities: [...lineages.identityPathByCurrentPath.entries()].sort(),
      records: lineages.records.map((record) => ({
        file: record.file,
        bytes: sha256(record.bytes),
        activeTerminal: record.activeTerminal,
      })),
    }),
  );
}

/** The taxonomy exactly as the scan resolves it. */
export async function scanDocumentTaxonomy(root: string): Promise<DecisionTaxonomy> {
  return (await loadDocumentLayoutContract(root)).taxonomy ?? defaultDecisionTaxonomy;
}

/** Collects the fingerprint while the scan walks; one recorder belongs to one scan attempt. */
export class RepositoryScanFingerprintRecorder {
  private readonly directories = new Map<string, string>();
  private readonly nestedWorkingTrees: string[] = [];
  private readonly files = new Map<string, FileStamp>();
  private readonly skillPackages = new Map<string, string>();
  private revision: string | null = null;
  private ignored: string | null = null;
  private lineages: string | null = null;
  private taxonomy: string | null = null;
  /** False when an input cannot be observed again exactly; the scan is then never reused. */
  private observable = true;

  constructor(
    private readonly root: string,
    private readonly projectId: string,
    private readonly walkable: (path: string) => boolean,
  ) {}

  /** The lineages and taxonomy the scan resolved paths and priorities with. */
  layout(lineages: DocumentMoveLineages, taxonomy: DecisionTaxonomy): void {
    this.lineages = lineagesDigest(lineages);
    this.taxonomy = sha256(canonicalJson(taxonomy));
  }

  git(revision: GitRevisionObservation, ignored: GitIgnoredPaths): void {
    this.revision = JSON.stringify(revision);
    if (ignored.identity === undefined) this.observable = false;
    else this.ignored = ignored.identity(this.walkable);
  }

  directory(absolute: string, entries: readonly Dirent[]): void {
    this.directories.set(absolute, listingDigest(entries));
  }

  nestedWorkingTree(absolute: string): void {
    this.nestedWorkingTrees.push(absolute);
  }

  /** `observedAtMilliseconds` is when the stat was asked for, not when the scan replays it. */
  file(path: string, absolute: string, stats: BigIntStats, observedAtMilliseconds: number): void {
    this.files.set(path, {
      absolute,
      stamp: fileStamp(stats),
      racy: fileStampRacy(stats, observedAtMilliseconds),
    });
  }

  skillPackage(absolute: string, contentHash: string): void {
    this.skillPackages.set(absolute, contentHash);
  }

  finish(): RepositoryScanFingerprint | null {
    if (
      !this.observable ||
      this.revision === null ||
      this.ignored === null ||
      this.lineages === null ||
      this.taxonomy === null
    )
      return null;
    return {
      root: this.root,
      projectId: this.projectId,
      walkable: this.walkable,
      revision: this.revision,
      ignored: this.ignored,
      lineages: this.lineages,
      taxonomy: this.taxonomy,
      directories: this.directories,
      nestedWorkingTrees: this.nestedWorkingTrees,
      files: this.files,
      skillPackages: this.skillPackages,
    };
  }
}

/** The racy files that still hold the scanned bytes, though their stamp cannot vouch for them. */
async function verifiedByBytes(
  racy: readonly { path: string; absolute: string }[],
  contentHashOf: (path: string) => string | null,
  signal: AbortSignal | undefined,
): Promise<Set<string>> {
  const verified = new Set<string>();
  for (let start = 0; start < racy.length; start += RACY_READS_AT_ONCE) {
    signal?.throwIfAborted();
    await Promise.all(
      racy.slice(start, start + RACY_READS_AT_ONCE).map(async ({ path, absolute }) => {
        if (sha256(await readFile(absolute)) === contentHashOf(path)) verified.add(path);
      }),
    );
  }
  return verified;
}

/** The files whose stamp moved, or whose racy stamp cannot vouch for the scanned bytes. */
async function movedFiles(
  fingerprint: RepositoryScanFingerprint,
  contentHashOf: (path: string) => string | null,
  observations: RepositoryScanObservations,
  signal: AbortSignal | undefined,
): Promise<{ path: string; file: FileStamp; stats: BigIntStats }[]> {
  const files = [...fingerprint.files];
  const observed = await observations.everyStat(
    files.map(([, file]) => file.absolute),
    signal,
  );
  const verified = await verifiedByBytes(
    files.flatMap(([path, { absolute, racy, stamp }], index) =>
      racy && fileStamp(observed[index]!.stats) === stamp ? [{ path, absolute }] : [],
    ),
    contentHashOf,
    signal,
  );
  const moved: { path: string; file: FileStamp; stats: BigIntStats }[] = [];
  for (const [index, [path, file]] of files.entries()) {
    const { stats, observedAtMilliseconds } = observed[index]!;
    const stamp = fileStamp(stats);
    if (stamp === file.stamp && (!file.racy || verified.has(path))) continue;
    const racy = fileStampRacy(stats, observedAtMilliseconds);
    moved.push({ path, file: { absolute: file.absolute, stamp, racy }, stats });
  }
  return moved;
}

/** What the walk of a fingerprinted scan read, observed again; null when more than files moved. */
async function walkedInputChanges(
  fingerprint: RepositoryScanFingerprint,
  contentHashOf: (path: string) => string | null,
  observations: RepositoryScanObservations,
  signal: AbortSignal | undefined,
): Promise<{
  moved: Awaited<ReturnType<typeof movedFiles>>;
  lineages: DocumentMoveLineages;
} | null> {
  const directories = [...fingerprint.directories];
  const listings = await observations.everyListing(
    directories.map(([absolute]) => absolute),
    signal,
  );
  if (directories.some(([, listing], index) => listingDigest(listings[index]!) !== listing))
    return null;
  for (const absolute of fingerprint.nestedWorkingTrees)
    if (!(await isNestedGitWorkingTree(absolute))) return null;
  const moved = await movedFiles(fingerprint, contentHashOf, observations, signal);
  for (const [directory, contentHash] of fingerprint.skillPackages)
    if ((await hashSkillPackage(directory)) !== contentHash) return null;
  const lineages = await loadDocumentMoveLineages({
    repositoryRoot: fingerprint.root,
    projectId: fingerprint.projectId,
  });
  if (
    lineagesDigest(lineages) !== fingerprint.lineages ||
    sha256(canonicalJson(await scanDocumentTaxonomy(fingerprint.root))) !== fingerprint.taxonomy
  )
    return null;
  return { moved, lineages };
}

/** Files and a revision that moved since a scan, when nothing else the scan read did. */
export interface RepositoryScanChanges {
  /** The files whose bytes are not vouched for, each with the stat the walk took of it. */
  files: { path: string; absolute: string; stats: BigIntStats }[];
  /** The revisions before and now, or null when the revision has not moved. */
  revision: { before: GitRevisionObservation; now: GitRevisionObservation } | null;
  /** What a scan of the repository as it is now would record. */
  fingerprint: RepositoryScanFingerprint;
  lineages: DocumentMoveLineages;
}

/**
 * Observes every input of the fingerprinted scan again. Any difference, or any failure to observe,
 * means the scan may no longer describe the repository. The Git opening, listings, and stats are
 * observed into `observations`, so the scan that replaces a scan that no longer holds reads them.
 */
export async function repositoryScanFingerprintHolds(
  fingerprint: RepositoryScanFingerprint,
  /** The scanned content hash of a racy file, whose bytes are compared instead of its stamp. */
  contentHashOf: (path: string) => string | null,
  observations: RepositoryScanObservations,
  signal?: AbortSignal,
): Promise<boolean> {
  const changes = await repositoryScanFingerprintChanges(
    fingerprint,
    contentHashOf,
    observations,
    signal,
  );
  return changes !== null && !repositoryScanChanged(changes);
}

export function repositoryScanChanged(changes: RepositoryScanChanges): boolean {
  return changes.files.length > 0 || changes.revision !== null;
}

/**
 * The files and the revision that moved since the fingerprinted scan (ADR-0990), or null when any
 * other input moved or could not be observed: the paths a scan reads, how it orders them, and which
 * skill packages it verifies are then no longer the ones it had.
 */
export async function repositoryScanFingerprintChanges(
  fingerprint: RepositoryScanFingerprint,
  contentHashOf: (path: string) => string | null,
  observations: RepositoryScanObservations,
  signal?: AbortSignal,
): Promise<RepositoryScanChanges | null> {
  try {
    const opening = await observations.opening(fingerprint.root, {});
    const revision = JSON.stringify(opening.revisionBefore);
    // Git reads its ignored paths in a process of its own, so the walk's inputs are observed
    // meanwhile (ADR-1043). Both end before this returns, whatever either finds.
    const [ignored, walked] = await Promise.allSettled([
      opening.observeIgnoredPaths(),
      walkedInputChanges(fingerprint, contentHashOf, observations, signal),
    ]);
    if (ignored.status === "rejected") throw ignored.reason;
    if (walked.status === "rejected") throw walked.reason;
    if (ignored.value.identity?.(fingerprint.walkable) !== fingerprint.ignored) return null;
    if (walked.value === null) return null;
    const { moved, lineages } = walked.value;
    const files = new Map(fingerprint.files);
    for (const { path, file } of moved) files.set(path, file);
    return {
      files: moved.map(({ path, file, stats }) => ({ path, absolute: file.absolute, stats })),
      revision:
        revision === fingerprint.revision
          ? null
          : {
              before: JSON.parse(fingerprint.revision) as GitRevisionObservation,
              now: opening.revisionBefore,
            },
      fingerprint: { ...fingerprint, revision, files },
      lineages,
    };
  } catch {
    // An abandoned check proves nothing about the repository, so it is not a changed one.
    if (signal?.aborted === true) throw signal.reason;
    return null;
  }
}

/** True when a file's stamp cannot vouch for its bytes, so only its scanned bytes can. */
export function repositoryScanFingerprintRacy(fingerprint: RepositoryScanFingerprint): boolean {
  for (const file of fingerprint.files.values()) if (file.racy) return true;
  return false;
}

/** A fingerprint as plain data, for a store that outlives the process that scanned. */
export interface StoredRepositoryScanFingerprint {
  root: string;
  projectId: string;
  revision: string;
  ignored: string;
  lineages: string;
  taxonomy: string;
  directories: [string, string][];
  nestedWorkingTrees: string[];
  files: [path: string, absolute: string, stamp: string][];
  skillPackages: [string, string][];
}

/** Only a fingerprint with no racy file is stored: its stamps alone vouch for its bytes. */
export function storedRepositoryScanFingerprint(
  fingerprint: RepositoryScanFingerprint,
): StoredRepositoryScanFingerprint | null {
  if (repositoryScanFingerprintRacy(fingerprint)) return null;
  return {
    root: fingerprint.root,
    projectId: fingerprint.projectId,
    revision: fingerprint.revision,
    ignored: fingerprint.ignored,
    lineages: fingerprint.lineages,
    taxonomy: fingerprint.taxonomy,
    directories: [...fingerprint.directories],
    nestedWorkingTrees: [...fingerprint.nestedWorkingTrees],
    files: [...fingerprint.files].map(([path, file]) => [path, file.absolute, file.stamp]),
    skillPackages: [...fingerprint.skillPackages],
  };
}

/** The paths a scan under this policy may walk: every path its exclusions leave. */
export function repositoryScanWalkable(
  policy: Pick<RepositoryKnowledgePolicy, "exclude">,
): (path: string) => boolean {
  const excluded = compileKnowledgeScannerExclusion(policy);
  return (path) => !excluded(path);
}

/** The stored fingerprint again, with the walk's reach under the policy it was scanned with. */
export function restoredRepositoryScanFingerprint(
  stored: StoredRepositoryScanFingerprint,
  policy: Pick<RepositoryKnowledgePolicy, "exclude">,
): RepositoryScanFingerprint {
  return {
    root: stored.root,
    projectId: stored.projectId,
    walkable: repositoryScanWalkable(policy),
    revision: stored.revision,
    ignored: stored.ignored,
    lineages: stored.lineages,
    taxonomy: stored.taxonomy,
    directories: new Map(stored.directories),
    nestedWorkingTrees: [...stored.nestedWorkingTrees],
    files: new Map(
      stored.files.map(([path, absolute, stamp]) => [path, { absolute, stamp, racy: false }]),
    ),
    skillPackages: new Map(stored.skillPackages),
  };
}
