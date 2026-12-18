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

async function filesUnchanged(
  fingerprint: RepositoryScanFingerprint,
  contentHashOf: (path: string) => string | null,
  observations: RepositoryScanObservations,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  // Every stamp is observed at once; libuv's thread pool bounds the calls in flight (ADR-0835).
  const unchanged = await Promise.all(
    [...fingerprint.files].map(async ([path, file]) => {
      signal?.throwIfAborted();
      const { stats } = await observations.stat(file.absolute);
      if (fileStamp(stats) !== file.stamp) return false;
      if (!file.racy) return true;
      const contentHash = contentHashOf(path);
      return contentHash !== null && sha256(await readFile(file.absolute)) === contentHash;
    }),
  );
  return unchanged.every(Boolean);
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
  try {
    const opening = await observations.opening(fingerprint.root, {});
    if (JSON.stringify(opening.revisionBefore) !== fingerprint.revision) return false;
    const ignored = await opening.observeIgnoredPaths();
    if (ignored.identity?.(fingerprint.walkable) !== fingerprint.ignored) return false;
    const listings = await Promise.all(
      [...fingerprint.directories].map(async ([absolute, listing]) => {
        signal?.throwIfAborted();
        return listingDigest(await observations.listing(absolute)) === listing;
      }),
    );
    if (!listings.every(Boolean)) return false;
    for (const absolute of fingerprint.nestedWorkingTrees)
      if (!(await isNestedGitWorkingTree(absolute))) return false;
    if (!(await filesUnchanged(fingerprint, contentHashOf, observations, signal))) return false;
    for (const [directory, contentHash] of fingerprint.skillPackages)
      if ((await hashSkillPackage(directory)) !== contentHash) return false;
    const lineages = await loadDocumentMoveLineages({
      repositoryRoot: fingerprint.root,
      projectId: fingerprint.projectId,
    });
    return (
      lineagesDigest(lineages) === fingerprint.lineages &&
      sha256(canonicalJson(await scanDocumentTaxonomy(fingerprint.root))) === fingerprint.taxonomy
    );
  } catch {
    // An abandoned check proves nothing about the repository, so it is not a changed one.
    if (signal?.aborted === true) throw signal.reason;
    return false;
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
