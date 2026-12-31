import { constants } from "node:fs";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { resolve } from "node:path";

import {
  canonicalJson,
  sha256,
  type RepositorySupplementalSource,
} from "@lervo/repository-knowledge";
import { readRepositoryFile, repositoryFileExists } from "@lervo/context";

import { inspectedMoment, type CapturedMoment, type InspectedMoment } from "./inspected-moment.js";
import type { TerminalLifecycleInspection } from "./terminal-hook-contract.js";
import { readCliPackageVersion } from "./version-command.js";

type LifecycleIssue = TerminalLifecycleInspection["issues"][number];

interface TerminalKnowledgeLifecycleCache {
  schemaVersion: 2;
  cliVersion: string;
  repositoryRevision: string;
  /** Absent in an entry of an earlier release, which then describes no known moment. */
  head?: string | null;
  unrevisedInputsDigest?: string;
  supplementalSourcesDigest: string;
  knowledgeProjectionDigest: string;
  issues: LifecycleIssue[];
  /** Agent-owned document drift attention (ADR-0464); never gates lifecycle status. */
  advisories?: LifecycleIssue[];
}

export interface TerminalKnowledgeLifecycleCacheEntry {
  issues: LifecycleIssue[];
  advisories: LifecycleIssue[];
}

/** A recorded entry as a report shows it: what it found, when, and whether it is this moment's. */
export interface RecordedKnowledgeLifecycle extends TerminalKnowledgeLifecycleCacheEntry {
  recordedAt: Date;
  current: boolean;
}

const CACHE_PATH = ".lervo/state/terminal-integration/knowledge-lifecycle-cache.json";
const MAXIMUM_CACHE_BYTES = 64 * 1024;
const KNOWLEDGE_PROJECTION_COORDINATE_PATHS = [
  ".lervo/state/knowledge/current/source-units.json",
  ".lervo/state/knowledge/current/structural/manifests/current.json",
] as const;
const HASH = /^sha256:[a-f0-9]{64}$/u;

function supplementalSourcesDigest(sources: RepositorySupplementalSource[]): string {
  return sha256(
    canonicalJson(
      sources.map((source) => ({
        path: source.path,
        kind: source.kind,
        classification: source.classification,
        contentHash: sha256(source.content),
        origin: source.origin,
        unitKind: source.unitKind,
        locator: source.locator,
        title: source.title,
        adapter: source.adapter,
      })),
    ),
  );
}

/**
 * Names the generated knowledge. The manifest grows with the repository and Lervo wrote it, so its
 * size bounds nothing here: one that was refused left a large repository without any record.
 */
async function knowledgeProjectionDigest(root: string): Promise<string | null> {
  const coordinates: Array<{ path: string; contentHash: string | null }> = [];
  for (const path of KNOWLEDGE_PROJECTION_COORDINATE_PATHS) {
    try {
      coordinates.push({
        path,
        contentHash: (await repositoryFileExists(root, path))
          ? sha256(await readRepositoryFile(root, path))
          : null,
      });
    } catch {
      return null;
    }
  }
  return sha256(canonicalJson(coordinates));
}

/** What names the state of a repository an entry describes, its supplemental sources aside. */
type RepositoryStateCoordinates = Required<
  Pick<
    TerminalKnowledgeLifecycleCache,
    | "cliVersion"
    | "repositoryRevision"
    | "head"
    | "unrevisedInputsDigest"
    | "knowledgeProjectionDigest"
  >
>;

async function cacheCoordinates(input: {
  root: string;
  moment: InspectedMoment;
  supplementalSources: RepositorySupplementalSource[];
}): Promise<
  | (RepositoryStateCoordinates &
      Pick<TerminalKnowledgeLifecycleCache, "supplementalSourcesDigest">)
  | null
> {
  const { repositoryRevision, head, unrevisedInputs } = input.moment;
  if (unrevisedInputs.digest === null)
    throw new Error("What a scan reads outside the repository revision could not be told.", {
      cause: unrevisedInputs.error,
    });
  const projectionDigest = await knowledgeProjectionDigest(input.root);
  if (projectionDigest === null) return null;
  return {
    cliVersion: readCliPackageVersion(),
    repositoryRevision,
    head,
    unrevisedInputsDigest: unrevisedInputs.digest,
    supplementalSourcesDigest: supplementalSourcesDigest(input.supplementalSources),
    knowledgeProjectionDigest: projectionDigest,
  };
}

function validIssue(value: unknown): value is LifecycleIssue {
  const issue = value as Partial<LifecycleIssue> | null;
  return (
    issue !== null &&
    typeof issue === "object" &&
    typeof issue.code === "string" &&
    issue.code.length >= 1 &&
    issue.code.length <= 128 &&
    typeof issue.command === "string" &&
    issue.command.length >= 1 &&
    issue.command.length <= 512 &&
    (issue.detail === undefined ||
      (typeof issue.detail === "string" && issue.detail.length <= 2 * 1024))
  );
}

function validateCache(value: unknown): TerminalKnowledgeLifecycleCache | null {
  const cache = value as Partial<TerminalKnowledgeLifecycleCache> | null;
  if (
    cache === null ||
    typeof cache !== "object" ||
    cache.schemaVersion !== 2 ||
    typeof cache.cliVersion !== "string" ||
    typeof cache.repositoryRevision !== "string" ||
    !HASH.test(cache.repositoryRevision) ||
    (cache.head !== undefined && cache.head !== null && typeof cache.head !== "string") ||
    (cache.unrevisedInputsDigest !== undefined &&
      (typeof cache.unrevisedInputsDigest !== "string" ||
        !HASH.test(cache.unrevisedInputsDigest))) ||
    typeof cache.supplementalSourcesDigest !== "string" ||
    !HASH.test(cache.supplementalSourcesDigest) ||
    typeof cache.knowledgeProjectionDigest !== "string" ||
    !HASH.test(cache.knowledgeProjectionDigest) ||
    !Array.isArray(cache.issues) ||
    cache.issues.length > 128 ||
    !cache.issues.every(validIssue) ||
    (cache.advisories !== undefined &&
      (!Array.isArray(cache.advisories) ||
        cache.advisories.length > 32 ||
        !cache.advisories.every(validIssue)))
  ) {
    return null;
  }
  return cache as TerminalKnowledgeLifecycleCache;
}

/**
 * The gates found for these files, sources, knowledge projection, and CLI version, whichever commit
 * HEAD named then. The end of a turn asks this: its declaration was judged for these files, and a
 * commit of them is no new work to judge (ADR-1165). A report of the present takes the whole entry.
 */
export async function readTerminalKnowledgeLifecycleGates(input: {
  root: string;
  moment: InspectedMoment;
  supplementalSources: RepositorySupplementalSource[];
}): Promise<LifecycleIssue[] | null> {
  const stored = await readStoredCache(input.root);
  if (stored === null) return null;
  const expected = await readableCoordinates(input);
  return expected !== null &&
    stored.cache.supplementalSourcesDigest === expected.supplementalSourcesDigest &&
    sameFiles(stored.cache, expected)
    ? stored.cache.issues
    : null;
}

/** Coordinates that cannot be read match no entry, so a reader treats them as a miss. */
async function readableCoordinates(input: Parameters<typeof cacheCoordinates>[0]) {
  return cacheCoordinates(input).catch(() => null);
}

/** The stored entry and when it was written, or null when there is none that can be read. */
async function readStoredCache(
  root: string,
): Promise<{ cache: TerminalKnowledgeLifecycleCache; recordedAt: Date } | null> {
  try {
    const target = resolve(root, CACHE_PATH);
    const stats = await lstat(target);
    if (!stats.isFile() || stats.isSymbolicLink() || stats.size > MAXIMUM_CACHE_BYTES) return null;
    const cache = validateCache(JSON.parse(await readFile(target, "utf8")));
    return cache === null ? null : { cache, recordedAt: stats.mtime };
  } catch {
    return null;
  }
}

/** The entry for exactly this moment, knowledge projection, CLI version, and these sources. */
export async function readTerminalKnowledgeLifecycleCacheEntry(input: {
  root: string;
  moment: InspectedMoment;
  supplementalSources: RepositorySupplementalSource[];
}): Promise<TerminalKnowledgeLifecycleCacheEntry | null> {
  const stored = await readStoredCache(input.root);
  if (stored === null) return null;
  const expected = await readableCoordinates(input);
  if (
    expected === null ||
    stored.cache.supplementalSourcesDigest !== expected.supplementalSourcesDigest ||
    !sameRepositoryState(stored.cache, expected)
  )
    return null;
  return { issues: stored.cache.issues, advisories: stored.cache.advisories ?? [] };
}

function sameRepositoryState(
  cache: TerminalKnowledgeLifecycleCache,
  expected: RepositoryStateCoordinates,
): boolean {
  return cache.head === expected.head && sameFiles(cache, expected);
}

/** The same state, whichever commit HEAD names. */
function sameFiles(
  cache: TerminalKnowledgeLifecycleCache,
  expected: RepositoryStateCoordinates,
): boolean {
  return (
    cache.cliVersion === expected.cliVersion &&
    cache.repositoryRevision === expected.repositoryRevision &&
    cache.unrevisedInputsDigest === expected.unrevisedInputsDigest &&
    cache.knowledgeProjectionDigest === expected.knowledgeProjectionDigest
  );
}

/**
 * The last entry a complete inspection recorded in this checkout, for a reader that only reports
 * (ADR-0923). `current` tells whether it describes this moment, knowledge projection, and CLI
 * version; an entry that does not is still returned, with when it was recorded. The execution
 * events it read are never compared: they change with every hook and cost a full traversal to read
 * (ADR-0776).
 */
export async function readRecordedKnowledgeLifecycle(input: {
  root: string;
  /** The checkout asked about: `root` unless a linked worktree reads the repository's entry. */
  checkoutRoot?: string;
  /** A capture of the checkout asked about. */
  repository: CapturedMoment;
}): Promise<RecordedKnowledgeLifecycle | null> {
  const stored = await readStoredCache(input.root);
  if (stored === null) return null;
  const expected = await readableCoordinates({
    root: input.root,
    moment: await inspectedMoment(input.checkoutRoot ?? input.root, input.repository),
    supplementalSources: [],
  });
  return {
    issues: stored.cache.issues,
    advisories: stored.cache.advisories ?? [],
    recordedAt: stored.recordedAt,
    current: expected !== null && sameRepositoryState(stored.cache, expected),
  };
}

export async function writeTerminalKnowledgeLifecycleCache(input: {
  root: string;
  moment: InspectedMoment;
  supplementalSources: RepositorySupplementalSource[];
  issues: LifecycleIssue[];
  advisories?: LifecycleIssue[];
}): Promise<void> {
  const advisories = input.advisories ?? [];
  if (
    !HASH.test(input.moment.repositoryRevision) ||
    input.issues.length > 128 ||
    !input.issues.every(validIssue) ||
    advisories.length > 32 ||
    !advisories.every(validIssue)
  ) {
    throw new Error("The terminal knowledge lifecycle cache input is invalid.");
  }
  const coordinates = await cacheCoordinates(input);
  if (coordinates === null)
    throw new Error("The terminal knowledge lifecycle cache coordinates are unavailable.");
  const directory = resolve(input.root, ".lervo/state/terminal-integration");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const directoryStats = await lstat(directory);
  if (!directoryStats.isDirectory() || directoryStats.isSymbolicLink())
    throw new Error("Unsafe terminal knowledge lifecycle cache directory.");
  const cache: TerminalKnowledgeLifecycleCache = {
    schemaVersion: 2,
    ...coordinates,
    issues: input.issues,
    ...(advisories.length === 0 ? {} : { advisories }),
  };
  const bytes = `${JSON.stringify(cache)}\n`;
  if (Buffer.byteLength(bytes) > MAXIMUM_CACHE_BYTES)
    throw new Error("The terminal knowledge lifecycle cache exceeds its storage limit.");
  const temporary = resolve(directory, `.knowledge-lifecycle-${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await open(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temporary, resolve(input.root, CACHE_PATH));
  } finally {
    await handle?.close();
    await rm(temporary, { force: true });
  }
}
