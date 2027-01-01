import type { Dirent } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";

import {
  listingDigest,
  observedScanInputs,
  scanInputChanges,
  type ObservedScanInputs,
  type RepositoryScanChanges,
  type RepositoryScanFingerprint,
} from "./scan-fingerprint.js";
import { scannedFileStamp } from "./scan-moved-files.js";
import type { RepositoryScanObservations } from "./scan-observations.js";
import { walkRepositoryScanTree, type ScanWalkFileStat, type ScanWalkStep } from "./scan-walk.js";

const GIT_ENTRY = ".git";

/** What the walk makes of a path that gives the scan a source or a file. */
export type ScanPathKind = Extract<ScanWalkStep["kind"], "file" | "excluded" | "symbolic_link">;

/** A path the walk found where the scan may not have had it. */
export type FoundScanPath =
  | { kind: "excluded" | "symbolic_link"; path: string }
  | {
      kind: "file";
      path: string;
      absolute: string;
      stat: Extract<ScanWalkFileStat, { kind: "observed" }>;
    };

/** Which paths a scan has now, when they may not be the ones an earlier scan had. */
export interface ScanPathChanges {
  /**
   * Every link and excluded name in the folders that were walked again, and each file new there but
   * for the generated ones the scan left out.
   */
  found: FoundScanPath[];
  /** Whether the walk still finds this path of the earlier scan, as what it was. */
  stands(path: string, kind: ScanPathKind): boolean;
}

/** What moved since a scan, its paths included; `paths` is null when they are the ones it had. */
export interface FollowedScanChanges extends RepositoryScanChanges {
  paths: ScanPathChanges | null;
}

/**
 * What moved since the fingerprinted scan (ADR-1169), or null when an input moved that decides more
 * than which paths a scan has, or could not be observed. A folder is walked again when its listing
 * moved, or when Git ignores something else in it; the others hold the paths they held.
 */
export async function repositoryScanPathChanges(asked: {
  fingerprint: RepositoryScanFingerprint;
  observations: RepositoryScanObservations;
  /** The generated files the scan left out, which are none of its files. */
  generatedPathsLeftOut: readonly string[];
  /** The policy's limit of the files a scan walks. */
  maxFiles: number;
  signal: AbortSignal | undefined;
}): Promise<FollowedScanChanges | null> {
  const { fingerprint } = asked;
  // A stored fingerprint gives a racy file as one that moved, so no bytes are ever judged.
  const inputs = { ...asked, bytesHold: () => false, paths: "any" as const };
  return observedScanInputs(inputs, async (observed) => {
    const folders = foldersToWalk(fingerprint, observed);
    if (folders.size === 0)
      return observed.missing.length > 0
        ? null
        : { ...scanInputChanges(fingerprint, observed), paths: null };
    const walked = await walkedFolders(asked, observed, folders);
    return walked === null ? null : withWalkedFolders(asked, observed, walked);
  });
}

/** The folders of the scan that may hold other paths now, by absolute path. */
function foldersToWalk(
  { root, directories, ignored }: RepositoryScanFingerprint,
  { relisted, freedWorkingTrees, ignoredNames }: ObservedScanInputs,
): Set<string> {
  const folders = new Set<string>();
  for (const [absolute, listing] of relisted) {
    folders.add(absolute);
    // A folder that became another working tree is no longer walked, which its parent's walk sees.
    if (absolute !== root && listing?.some(isGitEntry) === true) folders.add(dirname(absolute));
  }
  for (const absolute of freedWorkingTrees) folders.add(dirname(absolute));
  if (!isDeepStrictEqual(ignoredNames, ignored)) {
    const before = new Set(ignored);
    const now = new Set(ignoredNames);
    for (const name of [...ignored, ...ignoredNames])
      if (!before.has(name) || !now.has(name)) folders.add(dirname(resolve(root, name)));
  }
  // What lies in a folder that the scan did not reach is decided where the walk first meets it.
  return new Set([...folders].filter((absolute) => directories.has(absolute)));
}

function isGitEntry({ name }: Dirent): boolean {
  return name === GIT_ENTRY;
}

interface WalkedFolders {
  steps: ScanWalkStep[];
  /** What each folder that was walked again holds now, by its and their repository paths. */
  held: Map<string, Map<string, ScanWalkStep["kind"]>>;
  /** Folders of the scan that the walk no longer goes into, by repository path. */
  gone: Set<string>;
}

/** Walks each of `folders` that is still reached, and whatever new folder lies in it. */
async function walkedFolders(
  asked: Parameters<typeof repositoryScanPathChanges>[0],
  { ignored }: ObservedScanInputs,
  folders: ReadonlySet<string>,
): Promise<WalkedFolders | null> {
  const { root, directories, walkable } = asked.fingerprint;
  const walked: WalkedFolders = { steps: [], held: new Map(), gone: new Set() };
  // A scan records a folder before the folders in it.
  for (const absolute of directories.keys()) {
    const folder = repositoryPath(root, absolute);
    const parent = folderOf(folder);
    const beside = absolute === root ? undefined : walked.held.get(parent);
    // A file or a link may have taken the folder's name.
    const left = beside !== undefined && beside.get(folder) !== "directory_not_entered";
    if (left || walked.gone.has(parent)) {
      walked.gone.add(folder);
      continue;
    }
    if (!folders.has(absolute)) continue;
    const { steps, passedFileLimit } = await walkRepositoryScanTree({
      root: absolute,
      prefix: folder,
      enters: (directory) => !directories.has(directory),
      observations: asked.observations,
      excluded: (path) => !walkable(path),
      ignored: (path, isDirectory) => ignored.ignores(path, isDirectory),
      maxFiles: asked.maxFiles,
      ...(asked.signal === undefined ? {} : { signal: asked.signal }),
    });
    if (passedFileLimit) return null;
    const held = new Map<string, ScanWalkStep["kind"]>();
    for (const step of steps) {
      walked.steps.push(step);
      if ("path" in step && folderOf(step.path) === folder) held.set(step.path, step.kind);
    }
    walked.held.set(folder, held);
  }
  return walked;
}

function withWalkedFolders(
  { fingerprint, generatedPathsLeftOut }: Parameters<typeof repositoryScanPathChanges>[0],
  observed: ObservedScanInputs,
  { steps, held, gone }: WalkedFolders,
): FollowedScanChanges | null {
  const { root } = fingerprint;
  const reached = (folder: string) => !gone.has(folder);
  const stands = (path: string, kind: ScanPathKind): boolean => {
    const folder = folderOf(path);
    const now = held.get(folder);
    return reached(folder) && (now === undefined || now.get(path) === kind);
  };
  // A file that went while it was looked at, and not from a folder that was walked again.
  if (observed.missing.some((path) => stands(path, "file"))) return null;
  const files = new Map([...fingerprint.files].filter(([path]) => stands(path, "file")));
  const directories = new Map(
    [...fingerprint.directories].filter(([absolute]) => reached(repositoryPath(root, absolute))),
  );
  const nestedWorkingTrees = fingerprint.nestedWorkingTrees.filter((absolute) => {
    const folder = folderOf(repositoryPath(root, absolute));
    return reached(folder) && !held.has(folder);
  });
  const leftOut = new Set(generatedPathsLeftOut);
  const found: FoundScanPath[] = [];
  for (const step of steps) {
    if (step.kind === "failure") throw step.error;
    if (step.kind === "listing") directories.set(step.directory, listingDigest(step.entries));
    else if (step.kind === "nested_working_tree") nestedWorkingTrees.push(step.absolute);
    else if (step.kind === "excluded" || step.kind === "symbolic_link") found.push(step);
    else if (step.kind === "file" && !files.has(step.path) && !leftOut.has(step.path)) {
      const { path, absolute, stat } = step;
      if (stat.kind !== "observed") return null;
      files.set(path, scannedFileStamp(absolute, stat.stats, stat.observedAtMilliseconds, true));
      found.push({ kind: "file", path, absolute, stat });
    }
  }
  const moved = observed.moved.filter(({ path }) => stands(path, "file"));
  const now = { ...fingerprint, files, directories, nestedWorkingTrees };
  const ignored = observed.ignoredNames;
  const changes = scanInputChanges({ ...now, ignored }, { ...observed, moved });
  return { ...changes, paths: { found, stands } };
}

/** The repository path of a file or folder in `root`; empty for `root` itself. */
function repositoryPath(root: string, absolute: string): string {
  return relative(root, absolute).split(sep).join("/");
}

/** The repository path of the folder that holds `path`; empty for the repository itself. */
function folderOf(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}
