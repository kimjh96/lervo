// What the work room needs from this host (ADR-0700): the records in each repository's event store,
// the conversations in the launch records, and the agents' own commits and last messages. Nothing
// here asks a code host.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { promisify } from "node:util";

import type { HostedTranscriptItem } from "@lervo/adapter-contract";
import { openProjectStorage } from "@lervo/project-storage";
import { moveWork, readWorkLedger, WorkLedgerRead } from "@lervo/repository-knowledge-runtime";
import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
  resolveRegisteredRepository,
} from "@lervo/repository-registry";

import { noteFinishedConversations } from "./conversation-finished.js";
import {
  hostedLaunchRecordsPath,
  latestHostedLaunchOfSession,
  roomSessionRecords,
} from "./hosted-launch-records.js";
import { providerSessionDigest } from "./hosted-session-events.js";
import { loadRoomContext } from "./room-context.js";
import type { RoomContext } from "./room-delivery.js";
import { callWords, type Addressed } from "./room-turn.js";
import { pendingStart, pendingStartsPath } from "./room-starts.js";
import { sessionTranscript } from "./room-session-transcript.js";
import type { WorkRoomPorts } from "./work-room.js";
import type { OwnerDelegatePort } from "./work-room-deliveries.js";
import type { WorkArrival } from "./work-arrivals.js";
import { readProblemReasons } from "./work-problem-reason.js";
import { OwnerDelegates } from "./work-room-owner-delegate.js";
import { landedBy, onDefaultBranch } from "./work-landed.js";
import { claimPushedHeads } from "./work-pushed-marker.js";
import { notePushedHeadsAnswer } from "./pushed-heads-unanswered.js";
import { worktreeOfRecord } from "./workspace-worktree.js";

const execute = promisify(execFile);
const GIT_TIMEOUT_MS = 2_000;
const REFLOG_ENTRIES = 64;
/** A HEAD reflog entry this worktree made by committing, never a merge or a pull. */
const OWN_COMMIT = /^commit(?: \((?:amend|initial)\))?: /u;

async function git(cwd: string, args: readonly string[]): Promise<string | null> {
  try {
    return (await execute("git", ["-C", cwd, ...args], { timeout: GIT_TIMEOUT_MS })).stdout;
  } catch {
    return null;
  }
}

/** Whether this worktree made a commit since then that changes files. */
export async function committedFilesSince(worktree: string, sinceMs: number): Promise<boolean> {
  if (sinceMs === 0) return false;
  const format = "--format=%H%x09%gd%x09%gs";
  const reflog = ["reflog", "show", `-${REFLOG_ENTRIES}`, "--date=unix", format, "HEAD"];
  const lines = (await git(worktree, reflog))?.split("\n") ?? [];
  for (const line of lines) {
    const match = /^([a-f0-9]{40,64})\t.*@\{(\d+)\}\t(.*)$/u.exec(line);
    if (match === null || Number(match[2]) * 1000 < Math.floor(sinceMs / 1000) * 1000) continue;
    if (!OWN_COMMIT.test(match[3]!)) continue;
    const changed = await git(worktree, [
      "diff-tree",
      "--root",
      "--no-commit-id",
      "--name-only",
      "-r",
      match[1]!,
    ]);
    if (changed !== null && changed.trim() !== "") return true;
  }
  return false;
}

/**
 * The last message the agent wrote in a transcript, or with `sinceMs`, the words a call carries from
 * the turn that ran then ({@link callWords}): its earlier messages that ended an answer or that
 * `addressed` accepts, and the message that ends it, or else the last before the next user message.
 * A turn the owner's words joined may end early this way when its provider does not mark the end.
 */
export async function lastAgentMessage(
  items: AsyncIterable<HostedTranscriptItem>,
  sinceMs: number | null = null,
  addressed: Addressed = () => false,
): Promise<string | null> {
  let last: string | null = null;
  const said: string[] = [];
  const shown: string[] = [];
  for await (const { content, createdAtMs, endsTurn, endsAnswer } of items) {
    if (sinceMs !== null && createdAtMs < sinceMs) continue;
    if (content.kind === "agent_message") {
      last = content.text;
      if (sinceMs === null) continue;
      said.push(last);
      if (endsAnswer === true) shown.push(last);
      if (endsTurn === true) break;
    } else if (sinceMs !== null && last !== null && content.kind === "user_message") break;
  }
  return sinceMs === null ? last : callWords({ text: last, said, shown }, addressed);
}

/** A provider may note a message a little before the core noted that it came. */
const CLOCK_LEEWAY_MS = 2_000;

/** Whether the session's transcript shows the owner's message. */
export async function messageInTranscript({
  sessionId,
  saidAt,
  text,
}: Pick<WorkArrival, "sessionId" | "saidAt" | "text">): Promise<boolean> {
  const transcript = await sessionTranscript(sessionId);
  return transcript !== null && messageIn(transcript, saidAt, text);
}

export async function messageIn(
  items: AsyncIterable<HostedTranscriptItem>,
  saidAt: string,
  text: string,
): Promise<boolean> {
  const since = Date.parse(saidAt) - CLOCK_LEEWAY_MS;
  let found = false;
  for await (const { content, createdAtMs } of items)
    found ||=
      content.kind === "user_message" &&
      createdAtMs >= since &&
      content.text.trim() === text.trim();
  return found;
}

export function newWorkItemId(): string {
  return `pli_${randomBytes(12).toString("hex")}`;
}

/** The repository a session's launch names, and the worktree the session works in. */
async function checkoutOf(
  sessionId: string,
): Promise<{ readonly repositoryRoot: string; readonly worktree: string } | null> {
  const record = await latestHostedLaunchOfSession(hostedLaunchRecordsPath(), sessionId);
  if (record === null) return null;
  const repository = await resolveRegisteredRepository({
    registryPath: defaultRepositoryRegistryPath(),
    projectId: record.projectId,
  }).catch(() => null);
  if (repository === null) return null;
  const worktree = await worktreeOfRecord(repository.repositoryRoot, record);
  return worktree === null ? null : { repositoryRoot: repository.repositoryRoot, worktree };
}

async function worktreeOf(sessionId: string): Promise<string | null> {
  return (await checkoutOf(sessionId))?.worktree ?? null;
}

/**
 * The pushed heads of the session's worktree, claimed. ADR-0795: what Git could not answer is
 * noted for the attention report until an end there gets the answer.
 */
async function pushedOf(sessionId: string) {
  const checkout = await checkoutOf(sessionId).catch(() => null);
  if (checkout === null) return null;
  const claimed = await claimPushedHeads(checkout.worktree);
  if (claimed !== null)
    await notePushedHeadsAnswer(
      checkout.repositoryRoot,
      checkout.worktree,
      claimed.unanswered.length,
      new Date(),
    ).catch(() => undefined);
  return claimed;
}

/** A conversation as any of its sessions knows it. */
async function contextOf(workspaceId: string): Promise<RoomContext | null> {
  const [record] = await roomSessionRecords(hostedLaunchRecordsPath(), workspaceId);
  return record === undefined ? null : loadRoomContext(record.sessionId);
}

/**
 * The ports of the resident process; `runs` says whether a turn of a session runs now, or with a
 * time, whether one that may have run then still runs, `unreadable` takes a repository whose
 * records could not be read, `mentioned` what a turn's end said of its names, `unrecorded` a held
 * end judged before a call that was not saved, `nextNamed` the next steps a turn named, and
 * `delegateUnreadable` a repository whose owner's delegate could not be read.
 */
export function workRoomPorts(
  runs: WorkRoomPorts["runs"],
  unreadable: WorkRoomPorts["unreadable"],
  mentioned: WorkRoomPorts["mentioned"],
  unrecorded: WorkRoomPorts["unrecorded"],
  joinFailure: WorkRoomPorts["joinFailure"] = () => null,
  nextNamed: WorkRoomPorts["nextNamed"] | undefined,
  delegateUnreadable: OwnerDelegatePort["unreadable"],
): WorkRoomPorts {
  const delegates = new OwnerDelegates();
  const reads = new Map<string, WorkLedgerRead>();
  const readOf = (root: string): WorkLedgerRead => {
    const known = reads.get(root) ?? new WorkLedgerRead();
    reads.set(root, known);
    return known;
  };
  const now = () => new Date().toISOString();
  return {
    joinFailure,
    unrecorded,
    roots: async () =>
      (await listRegisteredRepositories(defaultRepositoryRegistryPath())).map(
        ({ repositoryRoot }) => repositoryRoot,
      ),
    ledger: async (root) => {
      const storage = await openProjectStorage(root);
      try {
        return readWorkLedger(storage, readOf(root));
      } finally {
        await storage.close();
      }
    },
    move: async (root, decide, digest = null) => {
      const storage = await openProjectStorage(root);
      try {
        const move = moveWork(storage, decide, {
          now: now(),
          providerSessionDigest: digest,
          read: readOf(root),
        });
        // Work that ended in a turn's end may have been a conversation's last, too.
        if (move.ok && move.events.length > 0)
          await noteFinishedConversations(
            storage.manifest.projectId,
            readWorkLedger(storage, readOf(root)),
          ).catch(() => undefined);
        return move;
      } finally {
        await storage.close();
      }
    },
    ownerDelegate: {
      of: (root, ledger) => delegates.of(root, ledger),
      unreadable: delegateUnreadable,
    },
    unreadable,
    mentioned,
    ...(nextNamed === undefined ? {} : { nextNamed }),
    contextOf,
    opening: async (workspaceId, agentId) =>
      (await pendingStart(pendingStartsPath(), workspaceId, agentId))?.text ?? null,
    runs,
    changedFiles: async (sessionId, sinceMs) => {
      const worktree = await worktreeOf(sessionId).catch(() => null);
      return worktree === null ? false : committedFilesSince(worktree, sinceMs);
    },
    landed: landedBy,
    onMain: onDefaultBranch,
    pushed: pushedOf,
    lastMessage: async (sessionId, since, addressed) => {
      const transcript = await sessionTranscript(sessionId).catch(() => null);
      const sinceMs = since === null || Number.isNaN(Date.parse(since)) ? null : Date.parse(since);
      return transcript === null
        ? null
        : lastAgentMessage(transcript, sinceMs, addressed).catch(() => null);
    },
    reasons: readProblemReasons,
    newItemId: newWorkItemId,
    sessionDigest: async (sessionId) => {
      const record = await latestHostedLaunchOfSession(hostedLaunchRecordsPath(), sessionId);
      return record === null ? null : providerSessionDigest(record.provider, sessionId);
    },
    now,
  };
}
