import { createHash } from "node:crypto";
import type { BigIntStats, Dirent } from "node:fs";
import { isDeepStrictEqual } from "node:util";

import { defaultDecisionTaxonomy, type DecisionTaxonomy } from "@lervo/project";
import { hashSkillPackage } from "@lervo/skills";

import { loadDocumentLayoutContract } from "./document-layout-contract.js";
import { isIgnorableFilesystemMetadata, isNestedGitWorkingTree } from "./filesystem-metadata.js";
import type { GitIgnoredPaths } from "./git-ignored-paths.js";
import type { GitRevisionObservation } from "./git-revision-source.js";
import { canonicalJson, sha256 } from "./integrity.js";
import { compileKnowledgeScannerExclusion } from "./knowledge-intake-policy.js";
import {
  movedFiles,
  scannedFileStamp,
  type FileStamp,
  type MovedFile,
  type ScannedBytesCheck,
} from "./scan-moved-files.js";
import type { RepositoryScanObservations } from "./scan-observations.js";
import { loadDocumentMoveLineages } from "./source-lineage.js";
import type { RepositoryKnowledgePolicy } from "./types.js";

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
  /** The ignored paths the walk can reach, as `GitIgnoredPaths.names` gives them. */
  ignored: readonly string[];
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

function taxonomyDigest(taxonomy: DecisionTaxonomy): string {
  return sha256(canonicalJson(taxonomy));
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
  private ignored: string[] | null = null;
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
    this.taxonomy = taxonomyDigest(taxonomy);
  }

  git(revision: GitRevisionObservation, ignored: GitIgnoredPaths): void {
    this.revision = JSON.stringify(revision);
    if (ignored.names === undefined) this.observable = false;
    else this.ignored = ignored.names(this.walkable);
  }

  directory(absolute: string, entries: readonly Dirent[]): void {
    this.directories.set(absolute, listingDigest(entries));
  }

  nestedWorkingTree(absolute: string): void {
    this.nestedWorkingTrees.push(absolute);
  }

  /** `observedAtMilliseconds` is when the stat was asked for, not when the scan replays it. */
  file(
    path: string,
    absolute: string,
    stats: BigIntStats,
    observedAtMilliseconds: number,
    bytesRead: boolean,
  ): void {
    this.files.set(path, scannedFileStamp(absolute, stats, observedAtMilliseconds, bytesRead));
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

/**
 * Whether the caller takes a repository that has other paths than the scan had: one that does not
 * is told so before the files are looked at.
 */
type ScanPathsAsked = "held" | "any";

/** Which paths the walk of a fingerprinted scan may find differently now. */
interface ObservedScanListings {
  /** Directories whose listing is not the one scanned; null for one that is not there. */
  relisted: Map<string, readonly Dirent[] | null>;
  /** Directories that were another working tree and are none now. */
  freedWorkingTrees: string[];
}

/** Everything a fingerprinted scan read, as it is now; its other inputs are those it read. */
export interface ObservedScanInputs extends ObservedScanListings {
  revision: GitRevisionObservation;
  ignored: GitIgnoredPaths;
  ignoredNames: readonly string[];
  moved: MovedFile[];
  /** Files of the scan that are not there. */
  missing: string[];
  lineages: DocumentMoveLineages;
  taxonomy: string;
}

async function observedListings(
  { directories, nestedWorkingTrees }: RepositoryScanFingerprint,
  observations: RepositoryScanObservations,
  signal: AbortSignal | undefined,
): Promise<ObservedScanListings> {
  const listings = await observations.everyListing([...directories.keys()], signal);
  const relisted: ObservedScanListings["relisted"] = new Map();
  for (const [index, [absolute, scanned]] of [...directories].entries()) {
    const listing = listings[index]!;
    if (listing === null || listingDigest(listing) !== scanned) relisted.set(absolute, listing);
  }
  const freedWorkingTrees: string[] = [];
  for (const absolute of nestedWorkingTrees)
    if (!(await isNestedGitWorkingTree(absolute))) freedWorkingTrees.push(absolute);
  return { relisted, freedWorkingTrees };
}

/** What the walk of a fingerprinted scan read, observed again; null when more than paths moved. */
async function observedWalkInputs(
  fingerprint: RepositoryScanFingerprint,
  bytesHold: ScannedBytesCheck,
  observations: RepositoryScanObservations,
  paths: ScanPathsAsked,
  signal: AbortSignal | undefined,
): Promise<Omit<ObservedScanInputs, "revision" | "ignored" | "ignoredNames"> | null> {
  const listings = await observedListings(fingerprint, observations, signal);
  if (paths === "held" && listings.relisted.size + listings.freedWorkingTrees.length > 0)
    return null;
  const files = await movedFiles(fingerprint.files, bytesHold, observations, signal);
  if (paths === "held" && files.missing.length > 0) return null;
  for (const [directory, contentHash] of fingerprint.skillPackages)
    if ((await hashSkillPackage(directory)) !== contentHash) return null;
  const lineages = await loadDocumentMoveLineages({
    repositoryRoot: fingerprint.root,
    projectId: fingerprint.projectId,
  });
  if (lineagesDigest(lineages) !== fingerprint.lineages) return null;
  const taxonomy = taxonomyDigest(await scanDocumentTaxonomy(fingerprint.root));
  return { ...listings, ...files, lineages, taxonomy };
}

/**
 * Observes every input of a fingerprinted scan again, for `judge`. Null when one moved that decides
 * more than which paths the scan has, or could not be observed, or when `judge` gives null.
 */
export async function observedScanInputs<T>(
  asked: {
    fingerprint: RepositoryScanFingerprint;
    /** Judges a racy file, whose bytes are compared instead of its stamp. */
    bytesHold: ScannedBytesCheck;
    observations: RepositoryScanObservations;
    paths: ScanPathsAsked;
    signal: AbortSignal | undefined;
  },
  judge: (inputs: ObservedScanInputs) => T | null | Promise<T | null>,
): Promise<T | null> {
  const { fingerprint, bytesHold, observations, paths, signal } = asked;
  try {
    const opening = await observations.opening(fingerprint.root, {});
    // Git reads its ignored paths in a process of its own, so the walk's inputs are observed
    // meanwhile (ADR-1043). Both end before this returns, whatever either finds.
    const [ignored, walked] = await Promise.allSettled([
      opening.observeIgnoredPaths(),
      observedWalkInputs(fingerprint, bytesHold, observations, paths, signal),
    ]);
    if (ignored.status === "rejected") throw ignored.reason;
    if (walked.status === "rejected") throw walked.reason;
    const ignoredNames = ignored.value.names?.(fingerprint.walkable);
    if (ignoredNames === undefined || walked.value === null) return null;
    const { revisionBefore: revision } = opening;
    return await judge({ ...walked.value, revision, ignored: ignored.value, ignoredNames });
  } catch {
    // An abandoned check proves nothing about the repository, so it is not a changed one.
    if (signal?.aborted === true) throw signal.reason;
    return null;
  }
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
  /** Judges a racy file, whose bytes are compared instead of its stamp. */
  bytesHold: ScannedBytesCheck,
  observations: RepositoryScanObservations,
  signal?: AbortSignal,
): Promise<boolean> {
  const changes = await repositoryScanFingerprintChanges(
    fingerprint,
    bytesHold,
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
  bytesHold: ScannedBytesCheck,
  observations: RepositoryScanObservations,
  signal?: AbortSignal,
): Promise<RepositoryScanChanges | null> {
  const asked = { fingerprint, bytesHold, observations, paths: "held" as const, signal };
  return observedScanInputs(asked, (inputs) =>
    isDeepStrictEqual(inputs.ignoredNames, fingerprint.ignored) &&
    inputs.taxonomy === fingerprint.taxonomy
      ? scanInputChanges(fingerprint, inputs)
      : null,
  );
}

/** The files and the revision that moved, for a scan whose paths are the ones it had. */
export function scanInputChanges(
  fingerprint: RepositoryScanFingerprint,
  { moved, revision, lineages, taxonomy }: ObservedScanInputs,
): RepositoryScanChanges {
  const now = JSON.stringify(revision);
  const files = new Map(fingerprint.files);
  for (const { path, file } of moved) files.set(path, file);
  return {
    files: moved.map(({ path, file, stats }) => ({ path, absolute: file.absolute, stats })),
    revision:
      now === fingerprint.revision
        ? null
        : { before: JSON.parse(fingerprint.revision) as GitRevisionObservation, now: revision },
    fingerprint: { ...fingerprint, revision: now, files, taxonomy },
    lineages,
  };
}

/** True when a file's stamp cannot vouch for its bytes, so only its scanned bytes can. */
export function repositoryScanFingerprintRacy(fingerprint: RepositoryScanFingerprint): boolean {
  for (const file of fingerprint.files.values()) if (file.racy) return true;
  return false;
}

/** The paths a scan under this policy may walk: every path its exclusions leave. */
export function repositoryScanWalkable(
  policy: Pick<RepositoryKnowledgePolicy, "exclude">,
): (path: string) => boolean {
  const excluded = compileKnowledgeScannerExclusion(policy);
  return (path) => !excluded(path);
}
