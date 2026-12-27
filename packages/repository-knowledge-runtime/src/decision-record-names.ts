// ADR-0995: the documents of a commit whose file names start with a decision number. Listing them
// reads every folder of the commit, so the list is kept with the commit it is about, and the next
// one follows from what differs between the two commits. A kept list is only a shortcut: one that
// is missing, does not read, or names a commit Git no longer has is made again from the whole tree.
import { relationWebReadsDocument } from "@lervo/repository-knowledge";

/** Where the list is kept between checks. */
export interface DecisionNamesFile {
  /** What was kept last, or null when nothing was. */
  read(): Promise<string | null>;
  /** Replaces it whole, so that no reader sees half of it. */
  write(text: string): Promise<void>;
}

interface NumberedDocuments {
  commit: string;
  paths: string[];
}

type Git = (args: string[]) => Promise<string>;

const COMMIT = /^[0-9a-f]{40,64}$/u;
const DECISION_NUMBER = /^\d{4,5}$/u;

/** What stands before the first dash of a file's name, where a decision record has its number. */
export const numberInName = (path: string) =>
  path.slice(path.lastIndexOf("/") + 1).split("-", 1)[0]!;

const isNumbered = (path: string) =>
  DECISION_NUMBER.test(numberInName(path)) && relationWebReadsDocument(path);

async function keptDocuments(file: DecisionNamesFile): Promise<NumberedDocuments | null> {
  try {
    const kept = JSON.parse((await file.read()) ?? "null") as Partial<NumberedDocuments> | null;
    const { commit, paths } = kept ?? {};
    if (typeof commit !== "string" || !COMMIT.test(commit)) return null;
    if (!Array.isArray(paths) || !paths.every((path) => typeof path === "string")) return null;
    return { commit, paths };
  } catch {
    return null;
  }
}

async function listedPaths(git: Git, commit: string): Promise<string[]> {
  const listed = await git(["ls-tree", "-r", "-z", "--name-only", "--full-tree", commit]);
  return listed.split("\0").filter(isNumbered);
}

/** The kept paths with what `commit` added and deleted since; null when Git cannot compare them. */
async function followedPaths(git: Git, kept: NumberedDocuments, commit: string) {
  const compare = ["diff-tree", "-r", "-z", "--name-status", "--no-renames", "--no-relative"];
  const differing = await git([...compare, "--diff-filter=AD", kept.commit, commit, "--"]).catch(
    () => null,
  );
  if (differing === null) return null;
  const paths = new Set(kept.paths);
  const fields = differing.split("\0");
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const path = fields[at + 1]!;
    if (fields[at] === "D") paths.delete(path);
    else if (isNumbered(path)) paths.add(path);
  }
  return [...paths];
}

/** Keeps the list for the next check. Gives the reason when it could not be kept, or null. */
async function unkeptReason(file: DecisionNamesFile, list: NumberedDocuments) {
  try {
    await file.write(`${JSON.stringify(list)}\n`);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * The numbered documents `commit`, a full commit ID, holds. `unkept` is why the list could not be
 * kept: the paths are right all the same, but the next check lists the whole commit again.
 */
export async function numberedDocumentPaths(
  git: Git,
  commit: string,
  file: DecisionNamesFile | null,
): Promise<{ paths: string[]; unkept: string | null }> {
  const kept = file === null ? null : await keptDocuments(file);
  if (kept?.commit === commit) return { paths: kept.paths, unkept: null };
  const followed = kept === null ? null : await followedPaths(git, kept, commit);
  const paths = followed ?? (await listedPaths(git, commit));
  return { paths, unkept: file === null ? null : await unkeptReason(file, { commit, paths }) };
}
