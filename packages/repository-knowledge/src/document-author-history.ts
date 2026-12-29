import { AsyncLocalStorage } from "node:async_hooks";

import { optionalGitRead } from "./optional-git-read.js";

/** The identity Lervo commits its own knowledge outputs with; its commits never prove ownership. */
export const LERVO_KNOWLEDGE_COMMIT_EMAIL = "knowledge@lervo.invalid";

const PATHSPEC_CHUNK = 256;
const HISTORY_COMMITS = 512;
/** Chunk histories one run keeps: four of the largest path sets an ownership check reads. */
const MAXIMUM_KEPT_CHUNKS = 64;

export interface CommitAuthor {
  name: string;
  email: string;
}
export type AuthorHistory = ReadonlyMap<string, readonly CommitAuthor[]>;

/** The histories earlier runs kept of one repository. */
export interface KeptAuthorHistories {
  readonly root: string;
  /** The kept history of these paths, or null when it may differ at `commit`. */
  find(commit: string, chunk: readonly string[]): Promise<AuthorHistory | null>;
  keep(commit: string, chunk: readonly string[], history: AuthorHistory): void;
}

interface HistoryReuseScope {
  /** False once `run` has settled; a continuation that outlives it reads without keeping. */
  open: boolean;
  chunks: Map<string, Promise<AuthorHistory | null>>;
  /** What earlier runs kept of one repository, when this run may use and extend it. */
  stored: KeptAuthorHistories | null;
}

const scopes = new AsyncLocalStorage<HistoryReuseScope>();

/**
 * Inside `run`, one commit's history of the same paths is read once. The commit names everything
 * it can reach, so a kept answer needs no check; a moved HEAD is another commit and is read.
 * With `stored`, a history an earlier run read is taken from there while it holds.
 */
export async function withAuthorHistoryReuse<T>(
  run: () => Promise<T>,
  stored: KeptAuthorHistories | null = null,
): Promise<T> {
  const scope: HistoryReuseScope = { open: true, chunks: new Map(), stored };
  try {
    return await scopes.run(scope, run);
  } finally {
    scope.open = false;
    scope.chunks.clear();
  }
}

/** One chunk's authors from what earlier runs kept, or from Git and then kept for later runs. */
async function storedOrReadChunk(
  stored: KeptAuthorHistories | null,
  root: string,
  commit: string,
  chunk: readonly string[],
): Promise<AuthorHistory | null> {
  if (stored === null || stored.root !== root) return readChunk(root, commit, chunk);
  const kept = await stored.find(commit, chunk);
  if (kept !== null) return kept;
  const history = await readChunk(root, commit, chunk);
  if (history !== null) stored.keep(commit, chunk, history);
  return history;
}

/** One chunk's authors by path, newest first, or null when Git could not read the history. */
async function readChunk(
  root: string,
  commit: string,
  chunk: readonly string[],
): Promise<AuthorHistory | null> {
  const output = await optionalGitRead(root, [
    "-c",
    "core.quotePath=false",
    "log",
    "--no-merges",
    `--max-count=${HISTORY_COMMITS}`,
    "--format=%x1e%an%x00%ae",
    "--name-only",
    commit,
    "--",
    ...chunk.map((path) => `:(literal)${path}`),
  ]);
  if (output === null) return null;
  const history = new Map<string, CommitAuthor[]>();
  const wanted = new Set(chunk);
  for (const entry of output.split("\x1e")) {
    const [identity, ...files] = entry.split("\n");
    const [name, email] = (identity ?? "").split("\0");
    if (name === undefined || email === undefined || email === LERVO_KNOWLEDGE_COMMIT_EMAIL)
      continue;
    const author = { name: name.trim(), email };
    for (const file of files) {
      if (!wanted.has(file)) continue;
      const authors = history.get(file);
      if (authors === undefined) history.set(file, [author]);
      else authors.push(author);
    }
  }
  return history;
}

function chunkHistory(
  root: string,
  commit: string,
  chunk: readonly string[],
): Promise<AuthorHistory | null> {
  const scope = scopes.getStore();
  if (scope?.open !== true) return readChunk(root, commit, chunk);
  const key = [root, commit, ...chunk].join("\0");
  const kept = scope.chunks.get(key);
  if (kept !== undefined) return kept;
  const reading = storedOrReadChunk(scope.stored, root, commit, chunk).then((history) => {
    // An unread history is asked again by the next caller instead of staying unread.
    if (history === null) scope.chunks.delete(key);
    return history;
  });
  scope.chunks.set(key, reading);
  while (scope.chunks.size > MAXIMUM_KEPT_CHUNKS)
    scope.chunks.delete(scope.chunks.keys().next().value!);
  return reading;
}

/** The authors of recent non-merge, non-Lervo commits that touched each path, newest first. */
export async function authorHistory(
  root: string,
  paths: readonly string[],
): Promise<AuthorHistory> {
  const history = new Map<string, readonly CommitAuthor[]>();
  const head = await optionalGitRead(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  if (head === null) return history;
  for (let start = 0; start < paths.length; start += PATHSPEC_CHUNK) {
    const chunk = await chunkHistory(root, head.trim(), paths.slice(start, start + PATHSPEC_CHUNK));
    for (const [path, authors] of chunk ?? []) history.set(path, authors);
  }
  return history;
}
