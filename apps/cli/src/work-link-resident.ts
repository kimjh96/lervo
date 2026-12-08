// The work link of the resident process (ADR-0700): the host's repositories, the wake each event store
// gives its readers, and one timer for a usage limit's reset. Nothing here runs on a cadence.
import { openProjectStorage, watchProjectEventChanges } from "@lervo/project-storage";
import { WORK_LEDGER_EVENT_TYPES } from "@lervo/repository-knowledge-runtime";
import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
} from "@lervo/repository-registry";

import { WorkArrivals, workArrivalsPath } from "./work-arrivals.js";
import { readWorkContext } from "./work-context.js";
import { type NoticeShown, WorkLink, type WorkNotice } from "./work-link.js";
import { mentionsShown, nextShown } from "./work-notices.js";
import { moveOldRecordsAtStart } from "./work-move-resident.js";
import { raiseRepositoriesAtStart, type RepositoryNotRaised } from "./work-raise.js";
import { WorkRoom, type WorkRoomPorts } from "./work-room.js";
import { readFailureLine, saveFailureLine } from "./work-save-failures.js";
import { messageInTranscript, newWorkItemId, workRoomPorts } from "./work-room-ports.js";
import type { RoomJoinFailures } from "./room-join-failures.js";

/** The longest delay a timer takes; a later reset is armed again when this one fires. */
const LONGEST_TIMER_MS = 2 ** 31 - 1;

function schedule(run: () => void, delayMs: number): () => void {
  const timer = setTimeout(run, Math.min(delayMs, LONGEST_TIMER_MS));
  return () => clearTimeout(timer);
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
      let seen = events.latest()?.seq ?? 0;
      const stop = watchProjectEventChanges(
        {
          path: storage.paths.eventDatabase,
          latest: () => events.latest(),
        },
        () => {
          const [first] = events.list({
            afterSeq: seen,
            limit: 1,
            types: WORK_LEDGER_EVENT_TYPES,
          });
          seen = events.latest()?.seq ?? seen;
          if (first !== undefined) changed();
        },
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
 * since when: the time a record changed goes to it whole (pli_da69b098).
 */
export function residentRoomPorts(
  link: () => Pick<WorkLink, "runs"> | undefined,
  report: (message: string) => void,
  notice: (sessionId: string, code: WorkNotice, shown?: NoticeShown) => void,
  joinFailures?: RoomJoinFailures,
): WorkRoomPorts {
  return workRoomPorts(
    (sessionId, at) => link()?.runs(sessionId, at) === true,
    (_root, error) => report(readFailureLine("work_records_unreadable", error)),
    (sessionId, backed) => notice(sessionId, "work_mentions", mentionsShown(backed)),
    (sessionId, error) => {
      report(saveFailureLine("work_turn_unrecorded", 1, error));
      notice(sessionId, "work_turn_unrecorded");
    },
    (workspaceId, agentId, code) => joinFailures?.take(workspaceId, agentId, code) ?? null,
    (sessionId, next) => notice(sessionId, "work_next", nextShown(next)),
    (_root, error) => report(readFailureLine("owner_delegate_unreadable", error)),
  );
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
  // records (ADR-0700). The old file is copied before anything can write it again.
  const moveOldRecords = moveOldRecordsAtStart(report);
  void room.first(async () => {
    notRaised = await raiseRepositoriesAtStart(report);
    await moveOldRecords();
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
