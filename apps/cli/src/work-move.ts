// Moving this host's old records into work records (ADR-0700, "Moving old records"). It runs when
// the core starts, before anything is delivered, and again at every start: what has moved is not
// moved twice, and nothing waits while a repository that moved before is only looked at again. What
// could not move is said, with the reason, and the next start tries again.
import type { ProjectStorage } from "@lervo/project-storage";
import {
  moveOldRecords,
  oldOwedAnswers,
  oldRecordsMovedBefore,
  type OldSource,
  WorkAdoptionError,
} from "@lervo/repository-knowledge-runtime";
import { type AdoptionDirectory, sha256, type WorkAgent } from "@lervo/repository-knowledge";
import { workRecordEventSchemaVersion, writerEventSchemaVersion } from "@lervo/event-contract";

import {
  conversationOf,
  isConversationLead,
  type HostedLaunchRecord,
} from "./hosted-launch-records.js";
import type { OldRoom } from "./old-room.js";

export interface WorkMoveRepository {
  readonly projectId: string;
  readonly repositoryRoot: string;
}

export interface WorkMovePorts {
  repositories(): Promise<readonly WorkMoveRepository[]>;
  /** Every launch record; it throws when they cannot be read. */
  launches(): Promise<readonly HostedLaunchRecord[]>;
  /** What the copies of the room's old file hold, and whether one could not be read. */
  room(): Promise<{ readonly room: OldRoom; readonly unreadable: boolean }>;
  /** Keeps the held messages to be shown once, each with its reader's next turn. */
  keep(room: OldRoom): Promise<unknown>;
  commitments(repositoryRoot: string): Promise<OldSource>;
  names(repositoryRoot: string): Promise<ReadonlyMap<string, string>>;
  open(repositoryRoot: string): Promise<ProjectStorage>;
  now(): string;
}

export type WorkMoveCode =
  | "repositories_unreadable"
  | "launch_records_unreadable"
  | "old_room_unreadable"
  | "old_room_uncopied"
  | "work_move_unreadable"
  | "work_arrivals_unreadable"
  | "old_messages_unkept"
  | "old_conversation_unknown"
  | "work_records_inactive"
  | "work_move_failed"
  | WorkAdoptionError["code"];

/** What has not moved: of one repository, or of the host when none is named. */
export interface UnmovedWork {
  readonly repositoryRoot: string | null;
  readonly code: WorkMoveCode;
  /** How many old records wait, when that is known. */
  readonly waiting: number | null;
}

export interface WorkMoveOutcome {
  readonly moved: number;
  readonly unmoved: readonly UnmovedWork[];
}

type Launches = readonly HostedLaunchRecord[];

const inConversation = (launches: Launches, workspaceId: string) =>
  launches.filter((record) => conversationOf(record) === workspaceId);

function projectOf(launches: Launches, workspaceId: string | null): string | null {
  if (workspaceId === null) return null;
  return inConversation(launches, workspaceId).at(-1)?.projectId ?? null;
}

function adoptionDirectory(
  launches: Launches,
  projectId: string,
  names: ReadonlyMap<string, string>,
): AdoptionDirectory {
  const leads = launches.filter(
    (record) => record.projectId === projectId && isConversationLead(record, record.workspaceId),
  );
  const lead = (record: HostedLaunchRecord | undefined): WorkAgent | null =>
    record?.agentId === undefined
      ? null
      : { kind: "agent", agentId: record.agentId, workspaceId: record.workspaceId };
  const sessions = new Map(
    launches.map(({ sessionId, agentId }) => [sha256(sessionId), agentId ?? null]),
  );
  return {
    agentOfSession: (digest) => sessions.get(digest) ?? null,
    leadOf: (workspaceId) => lead(leads.findLast((record) => record.workspaceId === workspaceId)),
    fallbackLead: lead(leads.findLast(({ agentId }) => agentId !== undefined)),
    nameOf: (agentId) => names.get(agentId) ?? agentId,
  };
}

/** The room's old records of one project. */
function roomSource(room: OldRoom, launches: Launches, projectId: string): OldSource {
  const here = ({ workspaceId }: { readonly workspaceId: string | null }) =>
    projectOf(launches, workspaceId) === projectId;
  return oldOwedAnswers(room.owed.filter(here), room.malformed.filter(here));
}

const size = ({ records }: OldSource): number =>
  records.commitments.length + records.owedAnswers.length + records.unreadable.length;

async function moveRepository(
  ports: WorkMovePorts,
  { projectId, repositoryRoot }: WorkMoveRepository,
  launches: Launches,
  readRoom: () => Promise<OldRoom | null>,
): Promise<WorkMoveOutcome> {
  const read = async (): Promise<OldSource[]> => {
    const room = await readRoom();
    return [
      await ports.commitments(repositoryRoot),
      ...(room === null ? [] : [roomSource(room, launches, projectId)]),
    ];
  };
  const failed = (code: WorkMoveCode, waiting: number | null): WorkMoveOutcome => ({
    moved: 0,
    unmoved: [{ repositoryRoot, code, waiting }],
  });
  let storage: ProjectStorage | undefined;
  try {
    storage = await ports.open(repositoryRoot);
    if (
      writerEventSchemaVersion(storage.writableEventSchemaVersion) < workRecordEventSchemaVersion
    ) {
      const waiting = (await read()).reduce((sum, source) => sum + size(source), 0);
      return waiting === 0 ? { moved: 0, unmoved: [] } : failed("work_records_inactive", waiting);
    }
    // A name is only what a record is called by: without one, the agent's ID says who it is.
    const names = await ports.names(repositoryRoot).catch(() => new Map<string, string>());
    const directory = adoptionDirectory(launches, projectId, names);
    const { written } = await moveOldRecords(storage, { read, directory, now: ports.now() });
    return { moved: Object.values(written).reduce((sum, count) => sum + count, 0), unmoved: [] };
  } catch (error) {
    return failed(error instanceof WorkAdoptionError ? error.code : "work_move_failed", null);
  } finally {
    await storage?.close().catch(() => undefined);
  }
}

/**
 * Whether a repository moved before, with what `known` holds of it; one that cannot be read did
 * not, so its move says why.
 */
async function movedBefore(
  ports: WorkMovePorts,
  repositoryRoot: string,
  known: readonly OldSource[],
): Promise<boolean> {
  let storage: ProjectStorage | undefined;
  try {
    storage = await ports.open(repositoryRoot);
    return oldRecordsMovedBefore(storage, known);
  } catch {
    return false;
  } finally {
    await storage?.close().catch(() => undefined);
  }
}

/**
 * Moves what each repository of this host has; one that fails stops no other. Repositories that
 * never moved come first, with those whose old answers a start could not read and this one can, and
 * `firstMoved` is called once they are done: only they are known to have old records that must be
 * work records before anything is delivered. The others are then looked at again.
 */
export async function moveHostRecords(
  ports: WorkMovePorts,
  firstMoved: () => void = () => undefined,
): Promise<WorkMoveOutcome> {
  const unmoved: UnmovedWork[] = [];
  const host = (code: WorkMoveCode, waiting: number | null = null) =>
    unmoved.push({ repositoryRoot: null, code, waiting });
  const readRoom = () =>
    ports.room().then(
      (read) => read.room,
      () => null,
    );
  const read = await ports.room().catch(() => null);
  const room = read?.room ?? null;
  if (read === null || read.unreadable) host("old_room_unreadable");
  if (room !== null) await ports.keep(room).catch(() => host("old_messages_unkept"));
  // Without both, no conversation has a project or a lead, so nothing moves to the wrong one.
  const launches = await ports.launches().catch(() => null);
  if (launches === null) host("launch_records_unreadable");
  const repositories = await ports.repositories().catch(() => null);
  if (repositories === null) host("repositories_unreadable");
  if (launches === null || repositories === null) return { moved: 0, unmoved };
  const known = new Set(repositories.map(({ projectId }) => projectId));
  const lost = [...(room?.owed ?? []), ...(room?.malformed ?? [])].filter(
    ({ workspaceId }) => !known.has(projectOf(launches, workspaceId) ?? ""),
  );
  if (lost.length > 0) host("old_conversation_unknown", lost.length);
  let moved = 0;
  const move = async (repository: WorkMoveRepository) => {
    const outcome = await moveRepository(ports, repository, launches, readRoom);
    moved += outcome.moved;
    unmoved.push(...outcome.unmoved);
  };
  const again: WorkMoveRepository[] = [];
  for (const repository of repositories) {
    const answers = room === null ? [] : [roomSource(room, launches, repository.projectId)];
    const known = answers.filter((source) => size(source) > 0);
    if (await movedBefore(ports, repository.repositoryRoot, known)) again.push(repository);
    else await move(repository);
  }
  firstMoved();
  for (const repository of again) await move(repository);
  return { moved, unmoved };
}
