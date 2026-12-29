// ADR-0930: the decision records the default branch holds. The resident reads the main checkout,
// and an agent may work on a branch there or leave a file half edited, so every merged record is
// read from the default branch's commit and never from the working tree.
import { execFile } from "@lervo/bounded-process";
import { promisify } from "node:util";

import {
  archiveScopes,
  assembleRelationWeb,
  decisionTextHash,
  documentAdr,
  extractRelationDocument,
  historicalDocumentMarker,
  relationContentHash,
  relationWebReadsDocument,
  relationWebTaxonomy,
  repositoryScanPriority,
  type DecisionComparisonStore,
  type MergedDocumentText,
  type RelationDocument,
  type RelationWeb,
} from "@lervo/repository-knowledge";

import { repositoryBaseBranch } from "./checkout-base-branch.js";
import { readRevisionFiles } from "./knowledge-output-format-scope.js";
import { documentProposalBaseRef } from "./document-proposal-base.js";

const execute = promisify(execFile);
const GIT_TIMEOUT_MS = 20_000;
const MAXIMUM_OUTPUT_BYTES = 64 * 1024 * 1024;
/** How many of a branch's newest updates are read before its whole log is. */
const NEWEST_UPDATES = 50;

async function git(root: string, args: string[], timeout = GIT_TIMEOUT_MS): Promise<string> {
  const { stdout } = await execute("git", args, {
    cwd: root,
    timeout,
    maxBuffer: MAXIMUM_OUTPUT_BYTES,
  });
  return stdout;
}

/**
 * The branch a decision counts as merged on. It is a remote's copy whenever there is one: a commit
 * on a local default branch has not been pushed, and the push is where its author is told. The
 * remote is `origin`, else the one the local branch follows, else the only one that has the branch.
 * A repository without a remote and without a branch of a usual name has only its own history.
 */
async function defaultBranchRef(root: string): Promise<string> {
  const base = await repositoryBaseBranch(root);
  if (base === null) return documentProposalBaseRef(root);
  const local = `refs/heads/${base}`;
  const listed = await git(root, [
    "for-each-ref",
    "--format=%(refname)%09%(upstream)%09%(upstream:track,nobracket)",
    local,
    `refs/remotes/*/${base}`,
  ]);
  const refs = listed
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => line.split("\t"));
  const copies = refs.map(([ref]) => ref!).filter((ref) => ref !== local);
  const origin = `refs/remotes/origin/${base}`;
  if (copies.includes(origin)) return origin;
  const [, upstream = "", track = ""] = refs.find(([ref]) => ref === local) ?? [];
  if (upstream.startsWith("refs/remotes/") && track !== "gone") return upstream;
  return copies.length === 1 ? copies[0]! : local;
}

/** The commit of that branch. */
async function defaultBranchCommit(root: string): Promise<string> {
  const ref = await defaultBranchRef(root);
  return (await git(root, ["rev-parse", "--verify", `${ref}^{commit}`])).trim();
}

/** The default branch's commit and the checkout's own, by which a branch can be compared later. */
export interface CheckoutRange {
  base: string;
  head: string;
}

export async function checkoutRange(checkout: string): Promise<CheckoutRange> {
  const ref = await defaultBranchRef(checkout);
  const named = await git(checkout, ["rev-parse", `${ref}^{commit}`, "HEAD^{commit}"]);
  const [base, head] = named.trim().split("\n") as [string, string];
  return { base, head };
}

/** The updates of `ref`'s copy here, newest first, by Git's own log of it. */
async function branchUpdates(checkout: string, ref: string, limit: readonly string[]) {
  const args = ["log", "-g", "--date=unix", "--format=%H %gd", ...limit, ref, "--"];
  return (await git(checkout, args)).split("\n").flatMap((line) => {
    const [, commit, updated] = /^([0-9a-f]+) .*@\{(\d+)\}$/u.exec(line) ?? [];
    return commit === undefined ? [] : [{ commit, at: Number(updated) }];
  });
}

/** What `ref` held before the oldest of its `count` updates; null when that update created it. */
async function beforeEveryUpdate(checkout: string, ref: string, count: number) {
  // Git reads `@{0}` of an empty log as the branch itself.
  if (count === 0) return null;
  try {
    return (await git(checkout, ["rev-parse", "--verify", `${ref}@{${count}}^{commit}`])).trim();
  } catch (error) {
    // Git's own refusal; a Git that did not run at all is no answer.
    if ((error as { code?: unknown }).code === 128) return null;
    throw error;
  }
}

/**
 * Where the default branch stood before an action that began at `at` put `head` on it: before the
 * update that moved the branch to `head`, else before the first update since `at`. The log's times
 * and `at` are compared in whole seconds. Null when the log does not say.
 */
async function defaultBranchBefore(checkout: string, ref: string, at: Date, head: string) {
  const began = Math.floor(at.getTime() / 1_000);
  const earlier = (updates: readonly { at: number }[]) =>
    updates.findIndex((update) => update.at < began);
  let updates = await branchUpdates(checkout, ref, [`--max-count=${NEWEST_UPDATES}`]);
  if (earlier(updates) === -1) updates = await branchUpdates(checkout, ref, []);
  const since = earlier(updates) === -1 ? updates : updates.slice(0, earlier(updates));
  const landing = since.findLastIndex(({ commit }) => commit === head);
  const before = updates[landing === -1 ? since.length : landing + 1];
  return before?.commit ?? beforeEveryUpdate(checkout, ref, updates.length);
}

/**
 * The commits of `heads` that the default branch holds. Each of the others is still compared with
 * the default branch as it is.
 */
export async function defaultBranchHeads(
  checkout: string,
  heads: readonly string[],
): Promise<string[]> {
  if (heads.length === 0) return [];
  const ref = await defaultBranchRef(checkout);
  const outside = new Set((await git(checkout, ["rev-list", ...heads, "--not", ref])).split("\n"));
  return heads.filter((head) => !outside.has(head));
}

/**
 * The same two commits after a push or a merge that began at `at`. Once it reached the default
 * branch, that branch holds `head` and the two no longer differ, so `head` is compared with where
 * the branch stood before. It throws when Git kept no trace of that.
 */
export async function checkoutRangeBefore(
  checkout: string,
  at: Date,
  head = "HEAD",
): Promise<CheckoutRange> {
  const ref = await defaultBranchRef(checkout);
  const named = await git(checkout, ["rev-parse", `${ref}^{commit}`, `${head}^{commit}`]);
  const [now, commit] = named.trim().split("\n") as [string, string];
  const held = await git(checkout, ["for-each-ref", `--contains=${commit}`, ref]);
  if (held === "") return { base: now, head: commit };
  const before = await defaultBranchBefore(checkout, ref, at, commit);
  if (before !== null) return { base: before, head: commit };
  throw new Error(`Git's log of ${ref} does not say where it stood at ${at.toISOString()}.`);
}

/** The blob of every document in `revision` the relation web reads; links are not documents. */
async function documentBlobs(root: string, revision: string): Promise<Map<string, string>> {
  const blobs = new Map<string, string>();
  for (const entry of (await git(root, ["ls-tree", "-r", "-z", revision])).split("\0")) {
    const [, blob, path] = /^100(?:644|755) blob ([0-9a-f]+)\t(.+)$/su.exec(entry) ?? [];
    if (blob !== undefined && path !== undefined && relationWebReadsDocument(path))
      blobs.set(path, blob);
  }
  return blobs;
}

/**
 * Brings the stored hash of every merged document up to `blobs`, reading only the ones whose bytes
 * changed, and returns the hashes with the texts it read.
 */
async function refreshMergedTexts(
  root: string,
  revision: string,
  blobs: ReadonlyMap<string, string>,
  store: DecisionComparisonStore,
): Promise<{ texts: Map<string, MergedDocumentText>; contents: Map<string, string> }> {
  const texts = store.mergedTexts();
  const changedPaths = [...blobs].flatMap(([path, blob]) =>
    texts.get(path)?.blob === blob ? [] : [path],
  );
  const contents = await readRevisionFiles(root, revision, changedPaths);
  const changed = [...contents].map(([path, content]): MergedDocumentText => {
    const adr = documentAdr(path, content);
    return {
      path,
      blob: blobs.get(path)!,
      contentHash: relationContentHash(content),
      decisionHash: adr === null ? null : decisionTextHash(content, adr),
    };
  });
  const gone = [...texts.keys()].filter((path) => !blobs.has(path));
  if (changed.length > 0 || gone.length > 0) store.replaceMergedTexts(changed, gone);
  for (const path of gone) texts.delete(path);
  for (const text of changed) texts.set(text.path, text);
  return { texts, contents };
}

export interface MergedDecisionRecords {
  /** The default branch's commit everything here was read from. */
  revision: string;
  /** The merged decision records and the relations their headers state. */
  web: RelationWeb;
  /** `decisionTextHash` of each merged record, by path. */
  hashes: ReadonlyMap<string, string>;
  /** The merged text of a document; null when the default branch does not hold it. */
  read(path: string): Promise<string | null>;
}

/**
 * Reads the merged records. A Git that cannot answer throws, so the step fails with that reason
 * instead of taking a draft for merged. `checkoutWeb` saves reading a record's relations again
 * where its bytes are the same.
 */
export async function mergedDecisionRecords(
  root: string,
  checkoutWeb: RelationWeb,
  store: DecisionComparisonStore,
): Promise<MergedDecisionRecords> {
  const revision = await defaultBranchCommit(root);
  const blobs = await documentBlobs(root, revision);
  const { texts, contents } = await refreshMergedTexts(root, revision, blobs, store);
  const hashes = new Map<string, string>();
  for (const { path, decisionHash } of texts.values())
    if (decisionHash !== null) hashes.set(path, decisionHash);
  const reused = (path: string): RelationDocument | null => {
    const document = checkoutWeb.documents.get(path);
    return document?.contentHash === texts.get(path)!.contentHash ? document : null;
  };
  const unread = [...hashes.keys()].filter((path) => reused(path) === null && !contents.has(path));
  for (const [path, content] of await readRevisionFiles(root, revision, unread))
    contents.set(path, content);
  const taxonomy = await relationWebTaxonomy(root);
  const scopes = archiveScopes(taxonomy);
  const documents = [...hashes.keys()].map((path): RelationDocument => {
    const document = reused(path);
    if (document !== null) return document;
    const content = contents.get(path);
    if (content === undefined) throw new Error(`Git returned no text for ${revision}:${path}`);
    return {
      ...extractRelationDocument({ path, content, observedRevision: revision }),
      role: repositoryScanPriority(path, taxonomy),
      historical: historicalDocumentMarker({ path, content, archiveScopes: scopes }) !== null,
    };
  });
  return {
    revision,
    hashes,
    web: assembleRelationWeb({
      documents,
      trackedFiles: [],
      packages: [],
      commands: [],
      lineage: [],
      observedRevision: revision,
    }),
    async read(path) {
      if (!blobs.has(path)) return null;
      const known = contents.get(path);
      if (known !== undefined) return known;
      const content = (await readRevisionFiles(root, revision, [path])).get(path) ?? null;
      if (content !== null) contents.set(path, content);
      return content;
    },
  };
}

/**
 * The paths that joined the default branch after `since`. Null when Git answers that it cannot
 * compare them, as when a rewritten branch lost that commit.
 */
export async function documentsMergedSince(
  root: string,
  since: string,
  revision: string,
): Promise<ReadonlySet<string> | null> {
  if (since === revision) return new Set();
  try {
    const args = ["diff", "--name-only", "--diff-filter=A", "-M", "-z", since, revision, "--"];
    return new Set((await git(root, args)).split("\0").filter((path) => path !== ""));
  } catch (error) {
    if (typeof (error as { code?: unknown }).code === "number") return null;
    throw error;
  }
}

/** The text the default branch holds of each path; one it does not hold is left out. */
export async function readDefaultBranchFiles(
  root: string,
  paths: readonly string[],
): Promise<Map<string, string>> {
  if (paths.length === 0) return new Map();
  return readRevisionFiles(root, await defaultBranchCommit(root), paths);
}

/** Of the given documents, by blob, those the default branch holds with the same bytes. */
export async function documentsDefaultBranchHolds(
  checkout: string,
  blobs: ReadonlyMap<string, string>,
  timeoutMs = GIT_TIMEOUT_MS,
): Promise<Set<string>> {
  const ref = await defaultBranchRef(checkout);
  const listed = await git(checkout, ["ls-tree", "-z", ref, "--", ...blobs.keys()], timeoutMs);
  const held = new Set<string>();
  for (const entry of listed.split("\0").filter(Boolean)) {
    const [state, path] = entry.split("\t") as [string, string];
    if (state.split(" ")[2] === blobs.get(path)) held.add(path);
  }
  return held;
}

/**
 * The commit where `HEAD` left the default branch. Where the two merged each other there is more
 * than one, and `git diff --merge-base` refuses to choose; this takes the one Git names first.
 */
async function checkoutStartCommit(checkout: string, timeoutMs: number): Promise<string> {
  const deadline = performance.now() + timeoutMs;
  const base = await defaultBranchCommit(checkout);
  const left = Math.max(1, Math.floor(deadline - performance.now()));
  try {
    return (await git(checkout, ["merge-base", base, "HEAD"], left)).trim();
  } catch (error) {
    // Git exits 1 without a word when there is none.
    if ((error as { code?: unknown }).code !== 1) throw error;
    throw new Error("The checkout shares no commit with the default branch.", { cause: error });
  }
}

/** A document's path and the blob a checkout holds of it. */
interface CheckoutDocument {
  path: string;
  blob: string;
}

/**
 * The documents a checkout holds that the default branch did not have when they parted, with the
 * blob of each: what its commits added or changed, and for `staged` its staged changes too.
 * `earlier` holds the paths among them that `earlierHead`, a commit the checkout stood at before,
 * had already added or changed; null without one, or when Git no longer has that commit.
 */
export async function checkoutChangedDocuments(
  checkout: string,
  upTo: "committed" | "staged",
  timeoutMs = GIT_TIMEOUT_MS,
  earlierHead: string | null = null,
): Promise<{ documents: CheckoutDocument[]; earlier: ReadonlySet<string> | null }> {
  const deadline = performance.now() + timeoutMs;
  const base = await checkoutStartCommit(checkout, timeoutMs);
  const left = () => Math.max(1, Math.floor(deadline - performance.now()));
  const changed = (compared: readonly string[]) => changedDocuments(checkout, compared, left());
  const [documents, earlier] = await Promise.all([
    changed(upTo === "staged" ? ["--cached", base] : [base, "HEAD"]),
    earlierHead === null
      ? null
      : changed([base, earlierHead]).catch(async (error: unknown) => {
          if (await holdsCommit(checkout, earlierHead, left())) throw error;
          return null;
        }),
  ]);
  return { documents, earlier: earlier && new Set(earlier.map(({ path }) => path)) };
}

/** Whether Git still has a commit; one that no branch or log names is removed by its cleanup. */
async function holdsCommit(checkout: string, commit: string, timeoutMs: number): Promise<boolean> {
  try {
    await git(checkout, ["cat-file", "-e", commit], timeoutMs);
    return true;
  } catch (error) {
    // Git exits 1 for an object it does not have, and also when it cannot open the pack or reach the
    // remote that holds it. Every record then counts as lost, which asks again for more, never less.
    if ((error as { code?: unknown }).code !== 1) throw error;
    return false;
  }
}

/** The documents that `git diff` finds added or changed between what `compared` names. */
async function changedDocuments(
  checkout: string,
  compared: readonly string[],
  timeoutMs: number,
): Promise<CheckoutDocument[]> {
  const args = ["diff", "--raw", "--no-abbrev", "--no-renames", "-z"];
  const fields = (await git(checkout, [...args, ...compared, "--"], timeoutMs)).split("\0");
  const documents: CheckoutDocument[] = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const [, , , blob, status] = fields[index]!.split(" ");
    const path = fields[index + 1]!;
    if ((status === "A" || status === "M") && relationWebReadsDocument(path))
      documents.push({ path, blob: blob! });
  }
  return documents;
}
