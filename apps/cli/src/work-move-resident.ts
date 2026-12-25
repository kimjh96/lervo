// The move of old records in the resident process (ADR-0700): this host's stores and files.
import { listAgents } from "@lervo/agent-workforce";
import { openProjectStorage } from "@lervo/project-storage";
import { readOldCommitments, withKnowledgeStoreAt } from "@lervo/repository-knowledge-runtime";
import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
} from "@lervo/repository-registry";

import {
  type HostedLaunchRecord,
  hostedLaunchRecordsPath,
  isHostedLaunchRecord,
  readHostedLaunchFile,
} from "./hosted-launch-records.js";
import { keepOldRoomMessages, oldRoomMessagesPath } from "./old-room-messages.js";
import { heldMessageReader } from "./room-held-text.js";
import { sessionTranscript } from "./room-session-transcript.js";
import { copyOldRoom, oldRoomCopiesPath, readOldRoomCopies } from "./old-room-copies.js";
import { roomRoutingPath } from "./old-room-state.js";
import { unreadableArrivals, workArrivalsPath } from "./work-arrivals.js";
import { moveHostRecords, type UnmovedWork, type WorkMovePorts } from "./work-move.js";
import { recordWorkMoveState, workMoveStatePath } from "./work-move-state.js";

/**
 * Every launch record; unlike the list's own readers it throws when the file cannot be read. It
 * keeps a continued session's records: the move names who wrote each old record by its session,
 * and a continued session wrote some of them, while the move never chooses a session to start.
 */
async function everyLaunch(path: string): Promise<HostedLaunchRecord[]> {
  const file = await readHostedLaunchFile(path, "kept");
  if (file.status === "absent") return [];
  if (file.status === "unreadable") throw new Error("The hosted launch records could not be read.");
  return file.entries.filter(isHostedLaunchRecord);
}

export function workMovePorts(environment: NodeJS.ProcessEnv = process.env): WorkMovePorts {
  return {
    repositories: () => listRegisteredRepositories(defaultRepositoryRegistryPath()),
    launches: () => everyLaunch(hostedLaunchRecordsPath(environment)),
    room: () => readOldRoomCopies(oldRoomCopiesPath(environment)),
    keep: (room) =>
      keepOldRoomMessages(
        oldRoomMessagesPath(environment),
        room,
        heldMessageReader(sessionTranscript),
      ),
    commitments: (root) => withKnowledgeStoreAt(root, readOldCommitments),
    names: async (root) =>
      new Map(
        (await listAgents(root, { readOnly: true })).map(({ agentId, displayName }) => [
          agentId,
          displayName,
        ]),
      ),
    open: (root) => openProjectStorage(root),
    now: () => new Date().toISOString(),
  };
}

/**
 * Copies the room's old file at once, then moves what is left and records what could not move. It
 * never stops the core from starting. `deliver` is called once nothing has to wait for the move any
 * more, also when it failed; the promise settles when all of it is over. The log line says how long
 * each part took.
 */
export function moveOldRecordsAtStart(
  report: (message: string) => void,
  environment: NodeJS.ProcessEnv = process.env,
): (deliver: () => void) => Promise<void> {
  const copied = copyOldRoom(roomRoutingPath(environment), oldRoomCopiesPath(environment));
  return async (deliver) => {
    const began = performance.now();
    let waited: number | null = null;
    const release = () => {
      waited ??= Math.round(performance.now() - began);
      deliver();
    };
    try {
      const ports = workMovePorts(environment);
      const { moved, unmoved } = await moveHostRecords(ports, release);
      const took = Math.round(performance.now() - began);
      report(`work_records_moved took_ms=${took} waited_ms=${waited ?? took} moved=${moved}`);
      const all: UnmovedWork[] = [
        ...(copied
          ? []
          : [{ repositoryRoot: null, code: "old_room_uncopied" as const, waiting: null }]),
        ...((await unreadableArrivals(workArrivalsPath(environment)))
          ? [{ repositoryRoot: null, code: "work_arrivals_unreadable" as const, waiting: null }]
          : []),
        ...unmoved,
      ];
      for (const { code } of all) report(code);
      await recordWorkMoveState(workMoveStatePath(environment), all, ports.now());
    } catch {
      report("work_move_unrecorded");
    } finally {
      release();
    }
  };
}
