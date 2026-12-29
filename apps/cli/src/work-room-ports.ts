// What the work room needs from this host (ADR-0700): the records in each repository's event store,
// the conversations in the launch records, and the agents' own commits and last messages. Nothing
// here asks a code host.
import { randomBytes } from "node:crypto";

import type { HostedTranscriptItem } from "@lervo/adapter-contract";
import { openProjectStorage } from "@lervo/project-storage";
import {
  keepPushedHeads,
  moveWork,
  OwnerTurnsKept,
  readWorkLedger,
  WorkLedgerRead,
} from "@lervo/repository-knowledge-runtime";
import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
  resolveRegisteredRepository,
} from "@lervo/repository-registry";

import { noteFinishedConversations } from "./conversation-finished.js";
import { hostedLaunchRecordsPath, latestHostedLaunchOfSession } from "./hosted-launch-records.js";
import { roomSessionRecords } from "./hosted-launch-conversations.js";
import { providerSessionDigest } from "./hosted-session-events.js";
import { loadRoomContext } from "./room-context.js";
import type { RoomContext } from "./room-delivery.js";
import { pendingStart, pendingStartsPath } from "./room-starts.js";
import { sessionTranscript } from "./room-session-transcript.js";
import type { WorkRoomPorts } from "./work-room.js";
import type { OwnerDelegatePort, WorkOfferPort } from "./work-room-port-contract.js";
import { callWordsReader } from "./work-call-words.js";
import type { WorkArrival } from "./work-arrivals.js";
import type { MessageShown } from "./work-messages.js";
import { readProblemReasons } from "./work-problem-reason.js";
import { readOriginWords } from "./work-origin-words.js";
import { OwnerDelegates } from "./work-room-owner-delegate.js";
import { DefaultBranchAnswers } from "./work-default-branch-answers.js";
import { LandedJudgments } from "./work-landed-judgments.js";
import { landedBy, landedFollows, type LandedKept, onDefaultBranch } from "./work-landed.js";
import { sessionPushes } from "./work-pushed-marker.js";
import { worktreeOfRecord } from "./workspace-worktree.js";
import { WorkOffers } from "./work-turn-offers.js";
import { HandedRunners } from "./work-wait-runners.js";
import { turnCommits } from "./work-turn-commits.js";

/** A provider may note a message a little before the core noted that it came. */
const CLOCK_LEEWAY_MS = 2_000;

/** What the session's transcript shows of the owner's message, for the turn that ended last. */
export async function messageInTranscript(
  { sessionId, saidAt, text }: Pick<WorkArrival, "sessionId" | "saidAt" | "text">,
  lastWords: string | null,
): Promise<MessageShown | null> {
  const transcript = await sessionTranscript(sessionId, Date.parse(saidAt) - CLOCK_LEEWAY_MS);
  return transcript === null ? null : messageIn(transcript, { saidAt, text, lastWords });
}

/**
 * A provider writes a message that joined a turn where its agent read it, under the time it came,
 * so the order of the lines says what came after it, never their times. The last words after the
 * message are the turn's answer to it; a message the next turn began with stands after them.
 */
export async function messageIn(
  items: AsyncIterable<HostedTranscriptItem>,
  {
    saidAt,
    text,
    lastWords,
  }: Pick<WorkArrival, "saidAt" | "text"> & { readonly lastWords: string | null },
): Promise<MessageShown> {
  const since = Date.parse(saidAt) - CLOCK_LEEWAY_MS;
  let shown: MessageShown = "absent";
  for await (const { content, createdAtMs } of items) {
    if (shown === "absent") {
      if (content.kind !== "user_message" || createdAtMs < since) continue;
      if (content.text.trim() !== text.trim()) continue;
      if (lastWords === null) return "shown";
      shown = "shown";
    } else if (content.kind === "agent_message" && content.text.trim() === lastWords?.trim())
      return "answered";
  }
  return shown;
}

export function newWorkItemId(): string {
  return `pli_${randomBytes(12).toString("hex")}`;
}

async function worktreeOf(sessionId: string): Promise<string | null> {
  const record = await latestHostedLaunchOfSession(hostedLaunchRecordsPath(), sessionId);
  if (record === null) return null;
  const repository = await resolveRegisteredRepository({
    registryPath: defaultRepositoryRegistryPath(),
    projectId: record.projectId,
  });
  return repository === null ? null : worktreeOfRecord(repository.repositoryRoot, record);
}

/** A conversation as any of its sessions knows it. */
async function contextOf(workspaceId: string): Promise<RoomContext | null> {
  const [record] = await roomSessionRecords(hostedLaunchRecordsPath(), workspaceId);
  return record === undefined ? null : loadRoomContext(record.sessionId);
}

/**
 * The ports of the resident process; `runs` says whether a turn of a session runs now, or with a
 * time, whether one that may have run then still runs, `judging` whether an end of a session waits
 * to be judged, `stopUnsaved` whether an agent's stop could
 * not be saved, `handsOut` whether this process gives calls out, `unreadable` takes a repository whose
 * records could not be read, `mentioned` what a turn's end said of its names, `unrecorded` a held
 * end judged before a call that was not saved, `nextNamed` the next steps a turn named,
 * `delegateUnreadable` a repository whose owner's delegate could not be read, `offerFailed` an
 * offer to a running turn that could not be written, read, or removed (ADR-0700).
 */
export function workRoomPorts(
  runs: WorkRoomPorts["runs"],
  judging: WorkRoomPorts["judging"],
  stopUnsaved: WorkRoomPorts["stopUnsaved"],
  handsOut: WorkRoomPorts["handsOut"],
  unreadable: WorkRoomPorts["unreadable"],
  mentioned: WorkRoomPorts["mentioned"],
  unrecorded: WorkRoomPorts["unrecorded"],
  joinFailure: WorkRoomPorts["joinFailure"] = () => null,
  nextNamed: WorkRoomPorts["nextNamed"] | undefined,
  delegateUnreadable: OwnerDelegatePort["unreadable"],
  offerFailed: WorkOfferPort["failed"],
): WorkRoomPorts {
  const delegates = new OwnerDelegates();
  const offers = new WorkOffers();
  const runners = new HandedRunners();
  const mainAnswers = new DefaultBranchAnswers();
  const ownerTurns = new OwnerTurnsKept();
  const landedJudgments: LandedKept = new LandedJudgments(mainAnswers);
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
    judging,
    stopUnsaved,
    handsOut,
    handedRuns: (root) => runners.live(root),
    stopRunner: (root, files) => runners.stop(root, files),
    offers: {
      of: (digest) => offers.of(digest),
      offer: (digest, offer) => offers.offer(digest, offer),
      told: (digest) => offers.told(digest),
      clear: (digest) => offers.clear(digest),
      failed: offerFailed,
    },
    changedFiles: (sessionId, sinceMs) => turnCommits(worktreeOf, sessionId, sinceMs),
    landedFollows,
    landed: (root, commits, approved) => landedBy(root, commits, approved, landedJudgments),
    onMain: (root, commits) => onDefaultBranch(root, commits, mainAnswers),
    pushed: (sessionId) => sessionPushes(worktreeOf, sessionId),
    keepPushed: (root, pushed) => keepPushedHeads(root, { ...pushed, at: new Date(now()) }),
    lastMessage: callWordsReader(sessionTranscript),
    reasons: readProblemReasons,
    ownerWords: (root, origin) => readOriginWords(root, origin, new Date(now()), ownerTurns),
    newItemId: newWorkItemId,
    sessionDigest: async (sessionId) => {
      const record = await latestHostedLaunchOfSession(hostedLaunchRecordsPath(), sessionId);
      return record === null ? null : providerSessionDigest(record.provider, sessionId);
    },
    now,
  };
}
