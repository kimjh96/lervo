// What the answer of a lifecycle inspection rests on besides the text of code files, so that an
// edit of one leaves the recorded answer standing (ADR-1191).
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { lervoRelativePaths } from "@lervo/project";

import { repositoryAgentArtifactForPath } from "./agent-artifact-profile.js";
import { SettledAnswersUnreadError } from "./document-freshness-assessment-store.js";
import { workingFreshnessAnswersDigest } from "./document-freshness-assessment-working-state.js";
import { loadDocumentLayoutContract } from "./document-layout-contract.js";
import { sha256 } from "./integrity.js";
import { codeFilePath } from "./repository-source-classification.js";
import { knowledgeScanPriorityClass, repositoryScanPriority } from "./scan-priority.js";
import { contentSnapshotSource } from "./scan-snapshot-ids.js";
import type {
  RepositoryKnowledgeScan,
  RepositorySource,
  RepositorySourceUnitIdentity,
} from "./types.js";

/** A step reads what it needs of Lervo's own files, whatever their names say. */
const LERVO_FOLDER = ".lervo/";

/** More exceptions than this would make the name of an answer long; then no code is left out. */
const MAXIMUM_READ_PATHS = 64;

/** What an answer rests on besides the paths of the code files. */
export interface AnswerApartFromCode {
  /** The code files whose bytes count all the same, in one order. */
  readPaths: string[];
  /**
   * The code file that shows that the generated knowledge is of other files, with the hash it had
   * when that was made. The answer stands while the file holds anything else. Null when it stands
   * whatever the code files hold.
   */
  outdatedBy: GeneratedFrom | null;
  /** Names the settled answers that held; an edit of code that one rests on takes it away. */
  settledAnswers: string;
}

interface GeneratedFrom {
  path: string;
  contentHash: string;
}

/**
 * Whether an inspection reads this file by its path alone: code by its extension, and no file of an
 * agent's or of Lervo's. Configuration is none, for some of it decides what a scan reads.
 */
export function codeReadByPathAlone(path: string): boolean {
  return (
    codeFilePath(path) &&
    !path.startsWith(LERVO_FOLDER) &&
    repositoryAgentArtifactForPath(path) === undefined
  );
}

/**
 * One hash over the files of a revision that leaves out the bytes of each code file but those at
 * `readPaths`. It still names every path, so a file that comes, goes, or is renamed moves it.
 */
export function revisionApartFromCode(
  files: Readonly<Record<string, string>>,
  readPaths: readonly string[],
): string {
  const read = new Set(readPaths);
  const held = Object.keys(files)
    .sort()
    .map((path) => (codeReadByPathAlone(path) && !read.has(path) ? path : [path, files[path]]));
  return sha256(JSON.stringify(held));
}

/**
 * Whether an answer that rests on `apart` stands for the files of `checkoutRoot`, whatever else
 * their code holds. The settled answers are those of `repositoryRoot`. When they cannot be read,
 * nothing says that the answer stands, and the inspection that follows tells why.
 */
export async function answerStandsApartFromCode(
  { outdatedBy, settledAnswers }: AnswerApartFromCode,
  asked: {
    repositoryRoot: string;
    checkoutRoot: string;
    files: Readonly<Record<string, string>>;
  },
): Promise<boolean> {
  if (outdatedBy !== null && asked.files[outdatedBy.path] === outdatedBy.contentHash) return false;
  try {
    const held = await workingFreshnessAnswersDigest(asked.repositoryRoot, asked.checkoutRoot);
    return held === settledAnswers;
  } catch (error) {
    if (error instanceof SettledAnswersUnreadError) return false;
    throw error;
  }
}

/**
 * What the answer of an inspection of `scan` rests on besides code, or null when the text of some
 * code file could change it. `generationAsked` says that the answer tells the generated knowledge
 * to be of other files; then a file has to show that, for code put back could make it of these.
 */
export async function answerApartFromCode(input: {
  repositoryRoot: string;
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  generationAsked: boolean;
}): Promise<AnswerApartFromCode | null> {
  const { taxonomy } = await loadDocumentLayoutContract(input.repositoryRoot);
  if (taxonomy === null) return null;
  // Such a file spends the budget of documents, which decides whether a scan covers them all.
  const readPaths = input.scan.sources
    .map(({ path }) => path)
    .filter(
      (path) =>
        codeReadByPathAlone(path) &&
        knowledgeScanPriorityClass(repositoryScanPriority(path, taxonomy)),
    );
  if (readPaths.length > MAXIMUM_READ_PATHS) return null;
  const outdatedBy = input.generationAsked
    ? await generationOutdatedBy(input.repositoryRoot, input.scan.sources)
    : "other_than_code";
  if (outdatedBy === null) return null;
  return {
    readPaths,
    outdatedBy: outdatedBy === "other_than_code" ? null : outdatedBy,
    settledAnswers: await workingFreshnessAnswersDigest(input.repositoryRoot),
  };
}

/**
 * What shows that the inventory of the generated knowledge is not of these sources. Null when
 * nothing does. A difference besides code is looked for first, for no edit of code undoes it.
 */
async function generationOutdatedBy(
  root: string,
  sources: readonly RepositorySource[],
): Promise<GeneratedFrom | "other_than_code" | null> {
  const generated = await inventoriedSources(root);
  if (generated === "absent") return "other_than_code";
  if (generated === null) return null;
  const present = sources.filter(contentSnapshotSource);
  if (present.length !== generated.size) return "other_than_code";
  let code: GeneratedFrom | null = null;
  for (const { path, contentHash } of present) {
    const earlier = generated.get(path);
    if (earlier === undefined) return "other_than_code";
    if (earlier === contentHash) continue;
    if (!codeReadByPathAlone(path)) return "other_than_code";
    if (earlier !== null) code ??= { path, contentHash: earlier };
  }
  return code;
}

/** The hash of each source in the inventory on disk; null when it does not say. */
async function inventoriedSources(
  root: string,
): Promise<ReadonlyMap<string, string | null> | "absent" | null> {
  let text: string;
  try {
    text = await readFile(resolve(root, lervoRelativePaths.knowledgeInventory), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "absent";
    throw error;
  }
  const inventory = parsedInventory(text);
  if (!Array.isArray(inventory?.sources)) return null;
  return new Map(
    inventory.sources
      .filter(contentSnapshotSource)
      .map(({ path, contentHash }) => [path, contentHash]),
  );
}

/** Null for text that is no JSON: a write that was cut off names no sources. */
function parsedInventory(text: string): Partial<Pick<RepositoryKnowledgeScan, "sources">> | null {
  try {
    return JSON.parse(text) as Partial<Pick<RepositoryKnowledgeScan, "sources">> | null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}
