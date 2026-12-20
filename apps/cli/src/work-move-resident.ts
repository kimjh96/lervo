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
 * never stops the core from starting.
 */
export function moveOldRecordsAtStart(
  report: (message: string) => void,
  environment: NodeJS.ProcessEnv = process.env,
): () => Promise<void> {
  const copied = copyOldRoom(roomRoutingPath(environment), oldRoomCopiesPath(environment));
  return async () => {
    try {
      const ports = workMovePorts(environment);
      const { unmoved } = await moveHostRecords(ports);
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
    }
  };
}
