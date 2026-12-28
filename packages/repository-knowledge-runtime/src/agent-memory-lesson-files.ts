import { messageText } from "@lervo/message-catalog";
import { recordEffectNotice } from "@lervo/project";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  AGENT_MEMORY_FILE_LIMIT,
  failingPlaces,
  isFailedCheckLesson,
  isJudgedLesson,
  isSentBackLesson,
  knowledgeStoreRequestId,
  lessonScope,
  namedFiles,
  parseAgentMemoryEntry,
  sentBackReasonKey,
  serializeAgentMemoryEntry,
  sha256,
  type AgentMemoryEntry,
  type KnowledgeStoreLedger,
} from "@lervo/repository-knowledge";

import { AGENT_MEMORY_STATE_ROOT, baseRef } from "./agent-memory-git.js";
import { changedFiles, filesAt } from "./agent-memory-pushed-change.js";
import type { AgentMemoryEvidenceCheck } from "./agent-memory-store.js";
import { readKnowledgeContent, readKnowledgeStore, writeKnowledge } from "./knowledge-store.js";
import { readPrivate, writePrivate } from "./instruction-capture-private-file.js";

/**
 * Lessons from a review or a check kept before a scope held exact files name the folders of a large
 * change, so they came with every file beside those they are about (ADR-1074). The knowledge
 * resident reads the change again from the commit each one rests on and adds its files, as one store
 * version. A reason work was sent back for also gets the files it names that stand on the base
 * branch, since what it asks for is often made outside the judged change. A failed check's lesson,
 * whatever its scope holds, gets the files its text gives as where it failed: the change often broke
 * a test it did not touch. Any other file a check names is a tool it ran (ADR-0896).
 *
 * The folders stay, and a lesson whose commit Git no longer holds, or whose files do not cover its
 * folders, stays as it was: it is never narrowed on a guess. A commit Git holds and could not read
 * fails the step after the others are written, so its reason is told and the next cycle tries again.
 * The judgment depends only on the shared store and Git, so another checkout marks nothing twice;
 * the state file only spares a read.
 */
const STATE_FILE = "lesson-files.json";
/**
 * Which filling this is. A checkout whose state holds an earlier one runs again: 1, which a state
 * without a number also is, left out where a check failed.
 */
const FILLING = 2;

export type LessonFilesBackfill =
  | { status: "done_before" }
  | { status: "moved" }
  | { status: "completed"; changed: number; kept: number; version: number | null };

interface Marked {
  itemId: string;
  entry: AgentMemoryEntry;
}

/** The repository itself, which older lessons name for the files at its root. */
const REPOSITORY_FOLDER = "./";

const isFolder = (path: string) => path.endsWith("/");

/** Whether a scope's path is the file, or a folder that holds it. */
const covers = (path: string, file: string) =>
  file === path || path === REPOSITORY_FOLDER || (isFolder(path) && file.startsWith(path));

/** Whether the entry is a judged lesson that names a folder for files it does not hold. */
function namesFolders(entry: AgentMemoryEntry): boolean {
  return (
    isJudgedLesson(entry) && entry.scope.files === undefined && entry.scope.paths.some(isFolder)
  );
}

/** The changed files the scope's paths stand for, or null when they do not cover every path. */
function filesOf(paths: readonly string[], changed: readonly string[]): string[] | null {
  const found = paths.map((path) => changed.filter((file) => covers(path, file)));
  if (found.some((files) => files.length === 0)) return null;
  return [...new Set(found.flat())];
}

/** The files a commit changed, null when Git holds no such commit, or why Git gave no answer. */
type Change = { files: string[] | null } | { unread: string };

/** The lessons to mark with their files, how many keep only their folders, and the reads failed. */
async function plan(
  store: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  root: string,
  checkEvidence: AgentMemoryEvidenceCheck,
): Promise<{ marks: Marked[]; kept: number; unread: string[] }> {
  const base = await baseRef(root);
  // Several lessons rest on one judged commit.
  const changes = new Map<string, Change>();
  const read = async (commit: string): Promise<Change> => {
    const held = await checkEvidence({ kind: "commit", sha: commit }, "feedback");
    if (held.verdict === "missing") return { files: null };
    if (held.verdict === "unverified") return { unread: `${commit}: ${held.reason}` };
    return changedFiles(root, commit, base).then(
      (files) => ({ files }),
      (error: unknown) => ({
        unread: `${commit}: ${error instanceof Error ? error.message : String(error)}`,
      }),
    );
  };
  const changeOf = async (commit: string): Promise<Change> => {
    const change = changes.get(commit) ?? (await read(commit));
    changes.set(commit, change);
    return change;
  };
  const onFolders: Marked[] = [];
  const checksOnFiles: Marked[] = [];
  // The parts of a reason share its commit and folders, and come on the files any of them names.
  const reasons = new Map<string, string[]>();
  for (const item of ledger.items.values()) {
    if (item.kind !== "agent_memory") continue;
    const entry = await readKnowledgeContent(store, item.contentHash).then(
      parseAgentMemoryEntry,
      () => null,
    );
    if (entry === null) continue;
    if (!namesFolders(entry)) {
      if (isFailedCheckLesson(entry)) checksOnFiles.push({ itemId: item.itemId, entry });
      continue;
    }
    onFolders.push({ itemId: item.itemId, entry });
    const key = sentBackReasonKey(entry);
    reasons.set(key, [...(reasons.get(key) ?? []), entry.text]);
  }
  const standing =
    onFolders.length + checksOnFiles.length === 0 ? [] : await filesAt(root, base ?? "HEAD");
  const named = (entry: AgentMemoryEntry, changed: readonly string[]): string[] =>
    isSentBackLesson(entry)
      ? namedFiles(reasons.get(sentBackReasonKey(entry))!.join("\n"), {
          changed,
          repository: standing,
        })
      : failingPlaces(entry.text, standing);
  const marks: Marked[] = [];
  let kept = 0;
  for (const { itemId, entry } of checksOnFiles) {
    const { files, paths } = entry.scope;
    const exact = files ?? paths;
    const all = [...new Set([...exact, ...failingPlaces(entry.text, standing)])];
    if (all.length === exact.length) continue;
    if (all.length > AGENT_MEMORY_FILE_LIMIT) kept += 1;
    else {
      // Files held beside folders grow alone; exact paths may now need folders to fit an entry.
      const widened = files === undefined ? lessonScope(all) : { files: all };
      marks.push({ itemId, entry: { ...entry, scope: { ...entry.scope, ...widened } } });
    }
  }
  for (const { itemId, entry } of onFolders) {
    const commit = entry.source.evidence.find((each) => each.kind === "commit");
    const change = commit === undefined ? { files: null } : await changeOf(commit.sha);
    if ("unread" in change) continue;
    const changed = change.files === null ? null : filesOf(entry.scope.paths, change.files);
    const files = changed && [...new Set([...changed, ...named(entry, changed)])];
    if (files === null || files.length > AGENT_MEMORY_FILE_LIMIT) kept += 1;
    else marks.push({ itemId, entry: { ...entry, scope: { ...entry.scope, files } } });
  }
  const unread = [...changes.values()].flatMap((each) => ("unread" in each ? [each.unread] : []));
  return { marks, kept, unread };
}

type Notice = Parameters<typeof recordEffectNotice>[1];

interface BackfillState {
  filling?: unknown;
  doneAt?: unknown;
  changed?: unknown;
  kept?: unknown;
  version?: unknown;
  /** A notice not written yet, tried again by each later cycle. */
  unsent?: Notice | null;
}

async function writeState(root: string, state: BackfillState): Promise<void> {
  await writePrivate(root, AGENT_MEMORY_STATE_ROOT, STATE_FILE, { schemaVersion: 1, ...state });
}

/** Tells the notice, keeping it as unsent when the journal refuses it. */
async function tell(notice: Notice | null, root: string): Promise<Notice | null> {
  if (notice === null) return null;
  return recordEffectNotice(root, notice).then(
    () => null,
    () => notice,
  );
}

function noticeOf(marks: readonly Marked[], kept: number, version: number, at: string): Notice {
  return {
    noticeId: `agent_memory_lesson_files:${version}`,
    occurredAt: at,
    effect: "agent_memory_lesson_files",
    targets: marks.map(({ itemId }) => itemId),
    reason: messageText("agentMemory.lessonFiles.reason", {
      marked: marks.length,
      kept,
      version,
    }),
    crossCheck: {
      reviewers: [messageText("agentMemory.lessonFiles.reviewer")],
      verdict: "agreed",
    },
    undo: messageText("agentMemory.lessonFiles.undo", { version }),
  };
}

/** Runs the backfill unless this checkout ran it; `moved` when a write landed meanwhile. */
export async function backfillLessonFiles(input: {
  store: KnowledgeStoreStorage;
  root: string;
  checkEvidence: AgentMemoryEvidenceCheck;
  now: Date;
}): Promise<LessonFilesBackfill> {
  const { store, root, checkEvidence, now } = input;
  const state = (await readPrivate(
    root,
    AGENT_MEMORY_STATE_ROOT,
    STATE_FILE,
  )) as BackfillState | null;
  if ((state?.unsent ?? null) !== null)
    await writeState(root, { ...state, unsent: await tell(state!.unsent!, root) });
  if (typeof state?.doneAt === "string" && state.filling === FILLING)
    return { status: "done_before" };
  const ledger = readKnowledgeStore(store);
  const { marks, kept, unread } = await plan(store, ledger, root, checkEvidence);
  const at = now.toISOString();
  let version: number | null = null;
  let notice: Notice | null = null;
  if (marks.length > 0) {
    const contents = new Map<string, Uint8Array>();
    const changes = marks.map(({ itemId, entry }) => {
      const bytes = serializeAgentMemoryEntry(entry);
      const contentHash = sha256(bytes);
      contents.set(contentHash, bytes);
      return { itemId, kind: "agent_memory" as const, contentHash };
    });
    const decision = await writeKnowledge(store, {
      request: {
        requestId: knowledgeStoreRequestId(["lesson_files", ledger.version, changes]),
        origin: "lervo",
        // An item written since it was read refuses the whole version, and the next cycle reads again.
        baseVersion: ledger.version,
        afterRequestIds: [],
        changes,
      },
      contents,
      writer: "local",
      now,
    });
    if (decision.outcome === "rejected") {
      if (decision.failureCode === "base_superseded") return { status: "moved" };
      throw new Error(`The lesson files backfill was refused: ${decision.detail}`);
    }
    version = decision.version;
    notice = noticeOf(marks, kept, version, at);
  }
  await writeState(root, {
    filling: FILLING,
    // A read that failed leaves the step undone, and the next cycle reads what is still unmarked.
    ...(unread.length === 0 ? { doneAt: at } : {}),
    changed: marks.length,
    kept,
    version,
    unsent: await tell(notice, root),
  });
  if (unread.length > 0)
    throw new Error(
      `Git could not tell the files of every commit (${unread.length} unread): ${unread[0]}`,
    );
  return { status: "completed", changed: marks.length, kept, version };
}
