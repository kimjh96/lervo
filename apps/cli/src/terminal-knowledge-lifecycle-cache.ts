import { constants } from "node:fs";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { resolve } from "node:path";

import {
  answerStandsApartFromCode,
  revisionApartFromCode,
  type AnswerApartFromCode,
} from "@lervo/repository-knowledge";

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
  /** When a review date changes the advisories; absent when none does (ADR-1180). */
  holdsUntil?: string;
  /**
   * What the entry rests on besides code (ADR-1191), with the revision apart from code it was made
   * for. Absent when the text of some code file could change it.
   */
  apartFromCode?: AnswerApartFromCode & { revision: string };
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
const HASH = /^sha256:[a-f0-9]{64}$/u;

/** What names the state of a repository an entry describes. */
type RepositoryStateCoordinates = Required<
  Pick<
    TerminalKnowledgeLifecycleCache,
    "cliVersion" | "repositoryRevision" | "head" | "unrevisedInputsDigest"
  >
>;

function cacheCoordinates(moment: InspectedMoment): RepositoryStateCoordinates {
  const { repositoryRevision, head, unrevisedInputs } = moment;
  if (unrevisedInputs.digest === null)
    throw new Error("What an inspection reads outside the repository revision could not be told.", {
      cause: unrevisedInputs.error,
    });
  return {
    cliVersion: readCliPackageVersion(),
    repositoryRevision,
    head,
    unrevisedInputsDigest: unrevisedInputs.digest,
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

function validApartFromCode(
  value: unknown,
): value is NonNullable<TerminalKnowledgeLifecycleCache["apartFromCode"]> {
  const apart = value as Partial<
    NonNullable<TerminalKnowledgeLifecycleCache["apartFromCode"]>
  > | null;
  if (apart === null || typeof apart !== "object") return false;
  const { revision, readPaths, outdatedBy, settledAnswers } = apart;
  return (
    typeof revision === "string" &&
    HASH.test(revision) &&
    typeof settledAnswers === "string" &&
    HASH.test(settledAnswers) &&
    Array.isArray(readPaths) &&
    readPaths.every((path) => typeof path === "string") &&
    (outdatedBy === null ||
      (typeof outdatedBy?.path === "string" && HASH.test(outdatedBy.contentHash)))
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
    (cache.holdsUntil !== undefined &&
      (typeof cache.holdsUntil !== "string" || Number.isNaN(Date.parse(cache.holdsUntil)))) ||
    (cache.apartFromCode !== undefined && !validApartFromCode(cache.apartFromCode)) ||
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
 * The gates found for these files, generated knowledge, and CLI version, whichever commit HEAD
 * named then. The end of a turn asks this: its declaration was judged for these files, and a
 * commit of them is no new work to judge (ADR-1165). A report of the present takes the whole entry.
 */
export async function readTerminalKnowledgeLifecycleGates(input: {
  root: string;
  moment: InspectedMoment;
}): Promise<LifecycleIssue[] | null> {
  const stored = await readStoredCache(input.root);
  if (stored === null) return null;
  return (await sameFiles(input.root, stored.cache, input.moment)) ? stored.cache.issues : null;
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

/** The entry for exactly this moment and CLI version. */
export async function readTerminalKnowledgeLifecycleCacheEntry(input: {
  root: string;
  moment: InspectedMoment;
  now?: Date | undefined;
}): Promise<TerminalKnowledgeLifecycleCacheEntry | null> {
  const stored = await readStoredCache(input.root);
  if (stored === null) return null;
  if (!(await sameRepositoryState(input.root, stored.cache, input.moment, input.now))) return null;
  return { issues: stored.cache.issues, advisories: stored.cache.advisories ?? [] };
}

async function sameRepositoryState(
  root: string,
  cache: TerminalKnowledgeLifecycleCache,
  moment: InspectedMoment,
  now = new Date(),
): Promise<boolean> {
  if (cache.holdsUntil !== undefined && now >= new Date(cache.holdsUntil)) return false;
  return cache.head === moment.head && sameFiles(root, cache, moment);
}

/** The same state, whichever commit HEAD names. Inputs that could not be told match no entry. */
async function sameFiles(
  root: string,
  cache: TerminalKnowledgeLifecycleCache,
  moment: InspectedMoment,
): Promise<boolean> {
  return (
    cache.cliVersion === readCliPackageVersion() &&
    moment.unrevisedInputs.digest !== null &&
    cache.unrevisedInputsDigest === moment.unrevisedInputs.digest &&
    namesFiles(root, cache, moment)
  );
}

/** Whether the entry was made for these files, or for others that differ only in code it did not read. */
async function namesFiles(
  root: string,
  { repositoryRevision, apartFromCode }: TerminalKnowledgeLifecycleCache,
  moment: InspectedMoment,
): Promise<boolean> {
  if (repositoryRevision === moment.repositoryRevision) return true;
  return (
    apartFromCode !== undefined &&
    revisionApartFromCode(moment.files, apartFromCode.readPaths) === apartFromCode.revision &&
    answerStandsApartFromCode(apartFromCode, { ...moment, repositoryRoot: root })
  );
}

/**
 * The last entry a complete inspection recorded in this checkout, for a reader that only reports
 * (ADR-0923). `current` tells whether it describes this moment and CLI version; an entry that
 * does not is still returned, with when it was recorded.
 */
export async function readRecordedKnowledgeLifecycle(input: {
  root: string;
  /** The checkout asked about: `root` unless a linked worktree reads the repository's entry. */
  checkoutRoot?: string;
  /** A capture of the checkout asked about. */
  repository: CapturedMoment;
  now?: Date | undefined;
}): Promise<RecordedKnowledgeLifecycle | null> {
  const stored = await readStoredCache(input.root);
  if (stored === null) return null;
  const { root, checkoutRoot = root, repository } = input;
  const moment = await inspectedMoment(checkoutRoot, repository, root);
  return {
    issues: stored.cache.issues,
    advisories: stored.cache.advisories ?? [],
    recordedAt: stored.recordedAt,
    current: await sameRepositoryState(root, stored.cache, moment, input.now),
  };
}

export async function writeTerminalKnowledgeLifecycleCache(input: {
  root: string;
  moment: InspectedMoment;
  issues: LifecycleIssue[];
  advisories?: LifecycleIssue[];
  holdsUntil?: string | null;
  apartFromCode?: AnswerApartFromCode | null;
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
  const coordinates = cacheCoordinates(input.moment);
  const directory = resolve(input.root, ".lervo/state/terminal-integration");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const directoryStats = await lstat(directory);
  if (!directoryStats.isDirectory() || directoryStats.isSymbolicLink())
    throw new Error("Unsafe terminal knowledge lifecycle cache directory.");
  const cache: TerminalKnowledgeLifecycleCache = {
    schemaVersion: 2,
    ...coordinates,
    ...(typeof input.holdsUntil === "string" ? { holdsUntil: input.holdsUntil } : {}),
    ...(input.apartFromCode == null
      ? {}
      : {
          apartFromCode: {
            ...input.apartFromCode,
            revision: revisionApartFromCode(input.moment.files, input.apartFromCode.readPaths),
          },
        }),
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
