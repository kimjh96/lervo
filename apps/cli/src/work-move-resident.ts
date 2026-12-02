// The move of old records in the resident process (ADR-0700): this host's stores and files.
import { listAgents } from "@lervo/agent-workforce";
import { openProjectStorage } from "@lervo/project-storage";
import {
  readOldCommitments,
  readPrivateJsonFile,
  withKnowledgeStoreAt,
} from "@lervo/repository-knowledge-runtime";
import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
} from "@lervo/repository-registry";

import {
  HOSTED_LAUNCH_FILE_BYTES,
  type HostedLaunchRecord,
  hostedLaunchRecordsPath,
  isHostedLaunchRecord,
} from "./hosted-launch-records.js";
import { keepOldRoomMessages, oldRoomMessagesPath } from "./old-room-messages.js";
import { readOldRoom } from "./old-room.js";
import { roomRoutingPath } from "./room-routing-store.js";
import { moveHostRecords, type WorkMovePorts } from "./work-move.js";
import { recordWorkMoveState, workMoveStatePath } from "./work-move-state.js";

/** Every launch record; unlike the list's own readers it throws when the file cannot be read. */
async function everyLaunch(path: string): Promise<HostedLaunchRecord[]> {
  const file = await readPrivateJsonFile(path, HOSTED_LAUNCH_FILE_BYTES);
  if (file.status === "absent") return [];
  const records =
    file.status === "read" ? (file.value as { records?: unknown } | null)?.records : null;
  if (!Array.isArray(records)) throw new Error("The hosted launch records could not be read.");
  return records.filter(isHostedLaunchRecord);
}

export function workMovePorts(environment: NodeJS.ProcessEnv = process.env): WorkMovePorts {
  return {
    repositories: () => listRegisteredRepositories(defaultRepositoryRegistryPath()),
    launches: () => everyLaunch(hostedLaunchRecordsPath(environment)),
    room: () => readOldRoom(roomRoutingPath(environment)),
    keep: (room) => keepOldRoomMessages(oldRoomMessagesPath(environment), room),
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

/** Moves what is left and records what could not move; it never stops the core from starting. */
export async function moveOldRecordsAtStart(report: (message: string) => void): Promise<void> {
  try {
    const ports = workMovePorts();
    const { unmoved } = await moveHostRecords(ports);
    for (const { code } of unmoved) report(code);
    await recordWorkMoveState(workMoveStatePath(), unmoved, ports.now());
  } catch {
    report("work_move_unrecorded");
  }
}
