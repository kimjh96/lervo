// The work link of the resident process (ADR-0700): the host's repositories, the wake each event store
// gives its readers, and one timer for a usage limit's reset. Nothing here runs on a cadence.
import { openProjectStorage, watchProjectEventChanges } from "@lervo/project-storage";
import { WORK_LEDGER_EVENT_TYPES } from "@lervo/repository-knowledge-runtime";
import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
} from "@lervo/repository-registry";
import type { EventStore } from "@lervo/storage-contract";

import { WorkArrivals, workArrivalsPath } from "./work-arrivals.js";
import { workCallTraceLine } from "./work-call-traces.js";
import { workLookLine } from "./work-look-cost.js";
import { workTurnEndLine } from "./work-turn-end-cost.js";
import { readWorkContext } from "./work-context.js";
import { macMemoryPressure } from "./mac-memory-pressure.js";
import {
  keepTurnsHeldForMemory,
  readTurnsHeldForMemory,
  turnsHeldForMemoryPath,
} from "./turns-held-for-memory.js";
import { type NoticeShown, WorkLink, type WorkNotice } from "./work-link.js";
import { mentionsShown, nextShown } from "./work-notices.js";
import { moveOldRecordsAtStart } from "./work-move-resident.js";
import { raiseRepositoriesAtStart, type RepositoryNotRaised } from "./work-raise.js";
import { WorkRoom, type WorkRoomPorts } from "./work-room.js";
import { failureShown, readFailureLine, saveFailureLine } from "./work-save-failures.js";
import { messageInTranscript, newWorkItemId, workRoomPorts } from "./work-room-ports.js";
import { turnCommitsUnknownLine } from "./work-turn-commits.js";
import { turnPushesUnknownLine } from "./work-pushed-marker.js";
import type { RoomJoinFailures } from "./room-join-failures.js";

/** The longest delay a timer takes; a later reset is armed again when this one fires. */
const LONGEST_TIMER_MS = 2 ** 31 - 1;

function schedule(run: () => void, delayMs: number): () => void {
  const timer = setTimeout(run, Math.min(delayMs, LONGEST_TIMER_MS));
  return () => clearTimeout(timer);
}

/**
 * What a repository's event head wakes: `changed` when a work event came since the last look, and
 * nothing for other events. A read that throws is logged once until one reads again, and the look
 * starts from the same place, so what it missed wakes the next one. The wake runs in a timer, where
 * an uncaught throw ends the process: on 2026-12-08 at 15:32:59Z the core of 0.95.1 met an event of
 * schema 25 that 0.96.0 had written, and that throw ended it (pli_873e1cb3).
 */
export function recordsWake(
  events: Pick<EventStore, "latest" | "list">,
  changed: () => void,
  report: (message: string) => void,
): () => void {
  let seen = events.latest()?.seq ?? 0;
  let failing = false;
  return () => {
    try {
      const [first] = events.list({ afterSeq: seen, limit: 1, types: WORK_LEDGER_EVENT_TYPES });
      seen = events.latest()?.seq ?? seen;
      failing = false;
      if (first !== undefined) changed();
    } catch (error) {
      if (!failing) report(readFailureLine("work_records_unreadable", error));
      failing = true;
    }
  };
}

/** Tells `changed` when a repository's work records changed, and not for its other events. */
async function watchRecords(
  changed: () => void,
  report: (message: string) => void,
): Promise<() => void> {
  const stops: (() => void)[] = [];
  for (const { repositoryRoot } of await listRegisteredRepositories(
    defaultRepositoryRegistryPath(),
  ))
    try {
      const storage = await openProjectStorage(repositoryRoot);
      const { events } = storage;
      const stop = watchProjectEventChanges(
        {
          path: storage.paths.eventDatabase,
          latest: () => events.latest(),
        },
        recordsWake(events, changed, report),
      );
      stops.push(() => {
        stop();
        void storage.close().catch(() => undefined);
      });
    } catch {
      report("work_records_unwatched");
    }
  return () => {
    for (const stop of stops) stop();
  };
}

/**
 * The work room's ports in the resident process, each failure said as its code with its error:
 * records that do not read, a held end that was not saved, and an owner's delegate that does not
 * read (ADR-0768). `link` is the work link once it is made, which knows whether a turn runs, and
 * since when: the time a record changed goes to it whole (pli_da69b098); which session's end waits
 * to be judged (pli_3c0801e7); whose stop it could not save; and whether it still gives calls out
 * (pli_3c8d04bb).
 */
export function residentRoomPorts(
  link: () => Pick<WorkLink, "runs" | "judging" | "stopUnsaved" | "handsOut"> | undefined,
  report: (message: string) => void,
  notice: (sessionId: string, code: WorkNotice, shown?: NoticeShown) => void,
  joinFailures?: RoomJoinFailures,
): WorkRoomPorts {
  const ports = workRoomPorts(
    (sessionId, at) => link()?.runs(sessionId, at) === true,
    (sessionId) => link()?.judging(sessionId) === true,
    (agent, sessionId) => link()?.stopUnsaved(agent, sessionId) === true,
    // Before the link is made, nothing asked another process for the turns.
    () => link()?.handsOut() !== false,
    (_root, error) => report(readFailureLine("work_records_unreadable", error)),
    (sessionId, backed) => notice(sessionId, "work_mentions", mentionsShown(backed)),
    (sessionId, error) => {
      report(saveFailureLine("work_turn_unrecorded", 1, error));
      notice(sessionId, "work_turn_unrecorded", failureShown(error));
    },
    (workspaceId, agentId, code) => joinFailures?.take(workspaceId, agentId, code) ?? null,
    (sessionId, next) => notice(sessionId, "work_next", nextShown(next)),
    (_root, error) => report(readFailureLine("owner_delegate_unreadable", error)),
    (error) => report(readFailureLine("work_offer_failed", error)),
  );
  // Why each call did or did not go out, so a late or missed turn is traced from the log alone.
  return {
    ...ports,
    ...(process.platform === "darwin"
      ? {
          memory: {
            level: macMemoryPressure((error) =>
              report(readFailureLine("memory_pressure_unread", error)),
            ),
            waits: (sessionId, reason) => notice(sessionId, "work_waits_for_memory", { reason }),
            left: async () => {
              const left = await readTurnsHeldForMemory(turnsHeldForMemoryPath());
              if (left !== "unreadable") return left;
              report("turns_held_for_memory_unread");
              return null;
            },
            keep: (held) => keepTurnsHeldForMemory(turnsHeldForMemoryPath(), held),
            unkept: (error) => report(readFailureLine("turns_held_for_memory_unkept", error)),
          },
        }
      : {}),
    callTraced: (trace) => report(workCallTraceLine(trace)),
    lookFailed: (error) => report(readFailureLine("work_look_failed", error)),
    looked: (look) => report(workLookLine(look)),
    turnEndTimed: (cost) => report(workTurnEndLine(cost)),
    commitsUnknown: (unread) => report(turnCommitsUnknownLine(unread)),
    pushesUnknown: (unread) => report(turnPushesUnknownLine(unread)),
  };
}

export function residentWorkLink(
  report: (message: string) => void,
  notice: (sessionId: string, code: WorkNotice, shown?: NoticeShown) => void,
  joinFailures?: RoomJoinFailures,
): WorkLink {
  let link: WorkLink | undefined;
  let notRaised: readonly RepositoryNotRaised[] = [];
  const room = new WorkRoom(residentRoomPorts(() => link, report, notice, joinFailures));
  // Before anything is recorded or given out, every repository gets records, and the old ones become
  // records (ADR-0700). The old file is copied before anything can write it again. A repository that
  // moved before is looked at again meanwhile, and no turn's end waits for that (pli_4f552d28).
  const moveOldRecords = moveOldRecordsAtStart(report);
  void room.first(async () => {
    notRaised = await raiseRepositoriesAtStart(report);
    await new Promise<void>((deliver) => void moveOldRecords(deliver));
  });
  link = new WorkLink(room, readWorkContext, {
    now: Date.now,
    schedule,
    notice,
    failed: (code, tries, error) => report(saveFailureLine(code, tries, error)),
    notRaised: (root) => notRaised.find((left) => left.root === root)?.code ?? null,
    watchRecords: (changed) => watchRecords(changed, report),
    arrivals: new WorkArrivals(workArrivalsPath(), newWorkItemId, report),
    newItemId: newWorkItemId,
    given: messageInTranscript,
  });
  return link;
}
