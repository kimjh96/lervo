// The work link of the resident process (ADR-0700): the room's ports with each failure said, the
// watched records, and one timer for the next time something is due. Nothing here runs on a cadence
// but what waits for memory (ADR-0984) or could not be read (ADR-0980).
import { randomBytes } from "node:crypto";

import { TurnPauseOffers } from "./turn-pause-offers.js";
import { WorkArrivals, workArrivalsPath } from "./work-arrivals.js";
import { workCallTraceLine } from "./work-call-traces.js";
import { workLookLine } from "./work-look-cost.js";
import { WatchedRecords } from "./work-records-watch.js";
import { WatchedRunEnds } from "./work-run-ends-watch.js";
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
import { TurnPauses } from "./work-turn-pauses.js";
import { turnPushesUnknownLine } from "./work-pushed-marker.js";
import type { RoomJoinFailures } from "./room-join-failures.js";

/** The longest delay a timer takes; a later reset is armed again when this one fires. */
const LONGEST_TIMER_MS = 2 ** 31 - 1;

function schedule(run: () => void, delayMs: number): () => void {
  const timer = setTimeout(run, Math.min(delayMs, LONGEST_TIMER_MS));
  return () => clearTimeout(timer);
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
    wordsUnkept: (error) => report(readFailureLine("work_words_unkept", error)),
    pushesUnknown: (unread) => report(turnPushesUnknownLine(unread)),
  };
}

export function residentWorkLink(
  report: (message: string) => void,
  notice: (sessionId: string, code: WorkNotice, shown?: NoticeShown) => void,
  joinFailures?: RoomJoinFailures,
  recordsRead?: WorkRoomPorts["recordsRead"],
): WorkLink {
  let link: WorkLink | undefined;
  let notRaised: readonly RepositoryNotRaised[] = [];
  // One watch of the records wakes the link and tells each look which of them changed (ADR-0980).
  const records = new WatchedRecords(report);
  // The ends of handed programs that the records do not say wake it too (ADR-1049).
  const runEnds = new WatchedRunEnds({ schedule, report });
  const room = new WorkRoom({
    ...residentRoomPorts(() => link, report, notice, joinFailures),
    recordsHead: (root) => {
      const head = records.head(root);
      return head === null ? null : head + runEnds.foundIn(root);
    },
    runEnds,
    ...(recordsRead === undefined ? {} : { recordsRead }),
  });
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
    watchRecords: async (changed) => {
      const stopRecords = await records.watch(changed);
      const stopRunEnds = runEnds.start(changed);
      return () => {
        stopRecords();
        stopRunEnds();
      };
    },
    arrivals: new WorkArrivals(workArrivalsPath(), newWorkItemId, report),
    newItemId: newWorkItemId,
    pauses: new TurnPauses(
      new TurnPauseOffers(),
      () => randomBytes(12).toString("hex"),
      (error) => report(readFailureLine("turn_pause_failed", error)),
    ),
    given: messageInTranscript,
  });
  return link;
}
