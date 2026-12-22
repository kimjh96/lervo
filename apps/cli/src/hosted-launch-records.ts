import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";

import type { HostedConversationMode, HostedLaunch } from "@lervo/adapter-contract";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";
import { defaultRepositoryRegistryPath } from "@lervo/repository-registry";

import { noteHostedLaunchEvictions } from "./hosted-launch-evictions.js";
import { retainRecords } from "./hosted-launch-retention.js";
import { wholeObjectsIn } from "./hosted-launch-salvage.js";
import { unreadFile } from "./hosted-launch-set-aside.js";
import { withPrivateFileLock } from "./private-file-lock.js";
import type { HostedWorkspaceBase } from "./workspace-base.js";

export type { HostedWorkspaceBase };

/**
 * Records kept per host; `retainRecords` chooses which. Lervo 0.73.0 and earlier keep the newest
 * this many by appending, so the bound stays the same for a host that rolls back.
 */
export const HOSTED_LAUNCH_RECORD_LIMIT = 256;
export const HOSTED_LAUNCH_FILE_BYTES = 1024 * 1024;

/**
 * What Lervo prepared for one hosted launch (Lervo ADE sessions, "Launch descriptor record").
 * It holds identifiers and digests only: no instruction text, environment values, credentials, or
 * absolute paths. The project and branch locate the workspace's worktree again.
 */
export interface HostedLaunchRecord {
  schemaVersion: 1;
  workspaceId: string;
  sessionId: string;
  provider: string;
  projectId: string;
  branch: string;
  conversationMode: HostedConversationMode;
  argumentDigest: string;
  settingsDigest: string | null;
  mcpConfigDigest: string | null;
  preparedAt: string;
  /** The project's work-record change count at launch, when it could be read (pli_e0cb9916). */
  workChanges?: number;
  /**
   * The conversation's latest activity the conversation list orders by: when it began, or when an
   * agent joined it. Reopening a conversation, or resuming a joined agent's session, keeps the
   * time it had, so opening a conversation never moves it in the list. Records without it count
   * their `preparedAt`.
   */
  listedAt?: string;
  /** Where the workspace started; records from before Lervo 0.47.7 have none. */
  base?: HostedWorkspaceBase;
  /**
   * The Lervo terminal hooks the launch added for events the worktree's project settings lack,
   * and whether they run the host launcher or, on an older install, the CLI (ADR-0632, S2a).
   * `everyReply` marks the ADR-0728 group added for the tools the knowledge handler does not
   * answer. Absent when the project hooks every event and runs that group.
   */
  terminalHooks?: { events: string[]; via: "launcher" | "cli"; everyReply?: true };
  /**
   * The agent whose session this is, and every agent the conversation started with (Lervo ADE
   * agents, "Participants and sessions"). Absent for a conversation started without agents.
   */
  agentId?: string;
  participants?: string[];
  /**
   * The team agent that started the conversation (Lervo ADE rooms, slice 2): its lead, or the
   * teammate that handed it to the lead (ADR-0657).
   */
  startedBy?: string;
  /**
   * `read` for an agent that joined the conversation (Lervo ADE rooms, "Participants and their
   * sessions"). Absent for the lead, whose session writes.
   */
  access?: "read";
  /**
   * The conversation a member workspace belongs to (ADR-0661): a member's session writes in its
   * own workspace, which this record names by `workspaceId` and `branch`, and takes part in the
   * conversation named here. Absent for a conversation's own records.
   */
  room?: string;
  /**
   * The conversation this one is a sub-conversation of (ADR-0666): the conversation whose agent
   * started it. Its reports to that agent go there. Absent for a top-level conversation.
   */
  parent?: string;
  /**
   * Whether the conversation's session host answers the agents' questions with choices (Lervo ADE
   * sessions, "Questions"), so its native sessions ask through the provider's stream.
   */
  questions?: true;
  /**
   * When `lervo workspace retire` removed the record's workspace. A retired workspace's records
   * leave first once the host keeps more than its bound; an open one's newest stay.
   */
  retiredAt?: string;
  /**
   * The members this conversation's records name may not be all: the host dropped the last record
   * of a member's workspace to stay within its bound (ADR-0884, `retainRecords`), or the record was
   * taken back from a file that did not read, which may have held others (`restoredRecords`).
   */
  membersForgotten?: true;
  /**
   * The session this one continues (ADR-0821): the agent's earlier session, whose provider record
   * reached `HOSTED_TRANSCRIPT_BOUND_BYTES` while it rested. Lervo removes that record once this
   * session is resumed after resting, and then drops the field.
   */
  continues?: string;
  /**
   * The session that continues this record's session (ADR-0821), in the same workspace. Every write
   * marks each record of a session that a record `continues`, so the mark outlives the `continues`
   * a later launch drops. A read that chooses or identifies a session leaves the record out.
   */
  continuedBy?: string;
}

/** What removing a workspace reads of its launch record: which one it is, and where it belongs. */
export type HostedPlace = Pick<
  HostedLaunchRecord,
  "workspaceId" | "projectId" | "branch" | "room" | "parent"
>;

/** The host's record file, next to the repository registry in the user state directory. */
export function hostedLaunchRecordsPath(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(defaultRepositoryRegistryPath(environment)), "hosted-launches.json");
}

/** A digest of the launch's program and arguments; the arguments may hold the instruction. */
export function launchArgumentDigest(launch: HostedLaunch): string {
  const hash = createHash("sha256").update(JSON.stringify([launch.program, ...launch.arguments]));
  return `sha256:${hash.digest("hex")}`;
}

export function isHostedLaunchRecord(value: unknown): value is HostedLaunchRecord {
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    record.schemaVersion === 1 &&
    ["workspaceId", "sessionId", "provider", "projectId", "branch", "preparedAt"].every(
      (key) => typeof record[key] === "string",
    ) &&
    (record.conversationMode === "native" || record.conversationMode === "cli") &&
    (record.listedAt === undefined || typeof record.listedAt === "string") &&
    (record.workChanges === undefined || Number.isSafeInteger(record.workChanges)) &&
    (record.access === undefined || record.access === "read") &&
    (record.room === undefined || typeof record.room === "string") &&
    (record.parent === undefined || typeof record.parent === "string") &&
    (record.questions === undefined || record.questions === true) &&
    (record.retiredAt === undefined || typeof record.retiredAt === "string") &&
    (record.membersForgotten === undefined || record.membersForgotten === true) &&
    (record.continues === undefined || typeof record.continues === "string") &&
    (record.continuedBy === undefined || typeof record.continuedBy === "string")
  );
}

/**
 * Which records of a continued session (ADR-0821) a read returns. The file keeps them; every reader
 * that chooses or identifies a session drops them, and only a reader of who wrote a past record,
 * such as the move of old work records (ADR-0700), or a write, which must not lose them, keeps them.
 */
export type ContinuedSessionRecords = "dropped" | "kept";

/**
 * The record file, for a reader that must tell a file that does not read from one without the
 * record it seeks. `entries` are the file's records in order, a malformed one included so that a
 * reader can refuse its own. `since` is when the file began without the records before it, because
 * there was no file or it did not read: whatever is older may have had a record that is not here.
 * Null for a file from before Lervo wrote it.
 */
export type HostedLaunchFile =
  | { readonly status: "absent" }
  | { readonly status: "unreadable" }
  | {
      readonly status: "read";
      readonly entries: readonly unknown[];
      readonly since: string | null;
    };

export async function readHostedLaunchFile(
  path: string,
  continued: ContinuedSessionRecords = "dropped",
): Promise<HostedLaunchFile> {
  const file = await readPrivateJsonFile(path, HOSTED_LAUNCH_FILE_BYTES);
  if (file.status === "absent") return { status: "absent" };
  const { records, since } =
    file.status === "read"
      ? ((file.value ?? {}) as { records?: unknown; since?: unknown })
      : { records: null, since: null };
  if (!Array.isArray(records)) return { status: "unreadable" };
  return {
    status: "read",
    entries: continued === "kept" ? records : withoutContinued(records),
    since: typeof since === "string" ? since : null,
  };
}

/**
 * The well-formed records, without a continued session's. Those of a file that does not read as a
 * whole are the ones that still do, so its conversations stay listed before a write replaces it.
 */
export async function readHostedLaunchRecords(path: string): Promise<HostedLaunchRecord[]> {
  const file = await readHostedLaunchFile(path);
  if (file.status === "read") return file.entries.filter(isHostedLaunchRecord);
  if (file.status === "absent") return [];
  const unread = await unreadFile(path).catch(() => null);
  return unread === null ? [] : withoutContinued(restoredRecords(unread.text));
}

/**
 * The whole records in the text of a file that does not read. What was lost beside them is unknown,
 * so each says its conversation may have had other members.
 */
function restoredRecords(text: string): HostedLaunchRecord[] {
  return withoutLostSuccessors(wholeObjectsIn(text, isHostedLaunchRecord)).map((record) => ({
    ...record,
    membersForgotten: true,
  }));
}

/**
 * `records` with `continuedBy` dropped where no later session of the same agent there came back, the
 * one that took its place included. The mark would hide the last record the conversation, or the
 * agent's part in it, still has.
 */
function withoutLostSuccessors(records: readonly HostedLaunchRecord[]): HostedLaunchRecord[] {
  return records.map((record, index) => {
    const { continuedBy, ...own } = record;
    if (continuedBy === undefined) return record;
    const replaced = records
      .slice(index + 1)
      .some(
        (later) =>
          later.workspaceId === record.workspaceId &&
          later.agentId === record.agentId &&
          later.access === record.access &&
          later.room === record.room,
      );
    return replaced ? record : own;
  });
}

/** The newest record of any session of `agentId`, or null when it has none. */
export async function latestHostedLaunchOfAgent(
  path: string,
  agentId: string,
): Promise<HostedLaunchRecord | null> {
  return (
    (await readHostedLaunchRecords(path)).findLast((record) => record.agentId === agentId) ?? null
  );
}

/** The time a record places its conversation in the list (`listedAt`, or its launch). */
export function listedTime(record: HostedLaunchRecord): string {
  return record.listedAt ?? record.preparedAt;
}

/**
 * What a write starts from. A file that does not read is set aside first, so nothing of it is lost,
 * and the write goes on from the records in it that still read.
 */
async function readForRewrite(
  path: string,
  at: string,
): Promise<{ entries: readonly unknown[]; since: string | null }> {
  let file = await readHostedLaunchFile(path, "kept");
  if (file.status === "unreadable") {
    const unread = await unreadFile(path);
    // The first read may have failed for a moment only.
    file = await readHostedLaunchFile(path, "kept");
    if (file.status === "unreadable") {
      await unread.setAside();
      return { entries: restoredRecords(unread.text), since: at };
    }
  }
  return file.status === "read" ? file : { entries: [], since: at };
}

/** How a write changes the records: each known one by `revise`, then `added` at the end. */
interface RecordsChange {
  readonly revise?: (record: HostedLaunchRecord) => HostedLaunchRecord;
  readonly added?: readonly HostedLaunchRecord[];
}

/**
 * Rewrites the records under the file's lock, keeping at most the bound (`retainRecords`), and
 * notes each record an open conversation lost to it. An entry of a shape this version does not know
 * stays as it is, in its place and outside the bound: another version of Lervo wrote it, within a
 * bound of its own, and this one never adds any.
 */
async function rewriteRecords(
  path: string,
  { revise = (record) => record, added = [] }: RecordsChange,
): Promise<void> {
  await withPrivateFileLock(path, async () => {
    const at = new Date().toISOString();
    const { entries, since } = await readForRewrite(path, at);
    const changed = markContinued([
      ...entries.map((entry) => (isHostedLaunchRecord(entry) ? revise(entry) : entry)),
      ...added,
    ]);
    const known = changed.flatMap((entry, index) =>
      isHostedLaunchRecord(entry) ? [{ entry, index }] : [],
    );
    const { kept, keptAt, evicted } = retainRecords(
      known.map(({ entry }) => entry),
      HOSTED_LAUNCH_RECORD_LIMIT,
    );
    const stays = new Map(kept.map((record, at) => [known[keptAt[at]!]!.index, record]));
    await writePrivateJsonFile(path, {
      schemaVersion: 1,
      ...(since === null ? {} : { since }),
      records: changed.flatMap((entry, index) =>
        isHostedLaunchRecord(entry) ? (stays.get(index) ?? []) : [entry],
      ),
    });
    await noteHostedLaunchEvictions(
      path,
      evicted.map((record) => ({
        at,
        conversationId: conversationOf(record),
        workspaceId: record.workspaceId,
        agentId: record.agentId ?? null,
        lead: isConversationLead(record, conversationOf(record)),
      })),
    );
  });
}

/**
 * Adds `record`, keeping at most `HOSTED_LAUNCH_RECORD_LIMIT` records. A record that continues a
 * session (ADR-0821) takes that session's place in every choice: the write marks the continued
 * session's records `continuedBy`, and reading drops them. The file keeps them for the move of old
 * work records, which names who wrote a past record by its session.
 */
export async function recordHostedLaunch(path: string, record: HostedLaunchRecord): Promise<void> {
  await rewriteRecords(path, { added: [record] });
}

/**
 * `entries` with each record of a session that another record continues marked `continuedBy` that
 * record's session. A mark already written stays.
 */
function markContinued(entries: readonly unknown[]): unknown[] {
  const continuing = continuingRecords(entries);
  if (continuing.length === 0) return [...entries];
  return entries.map((kept) => {
    if (!isHostedLaunchRecord(kept) || kept.continuedBy !== undefined) return kept;
    const successor = continuing.find((record) => continues(record, kept));
    return successor === undefined ? kept : { ...kept, continuedBy: successor.sessionId };
  });
}

/** The records that say their session continues another. */
function continuingRecords(entries: readonly unknown[]): HostedLaunchRecord[] {
  return entries.filter(isHostedLaunchRecord).filter((record) => record.continues !== undefined);
}

/**
 * `entries` without the records of a continued session: those marked `continuedBy`, and those of a
 * session another record continues that no write has marked yet, such as a pair Lervo 0.102.9 or
 * earlier wrote. A malformed entry stays for its reader to judge.
 */
function withoutContinued<Entry>(entries: readonly Entry[]): Entry[] {
  const continuing = continuingRecords(entries);
  return entries.filter(
    (kept) =>
      !isHostedLaunchRecord(kept) ||
      (kept.continuedBy === undefined && !continuing.some((record) => continues(record, kept))),
  );
}

/** Whether `kept` is a record of the session `record` continues, in the same workspace. */
function continues(record: HostedLaunchRecord, kept: HostedLaunchRecord): boolean {
  return (
    record.continues !== undefined &&
    kept.sessionId === record.continues &&
    kept.workspaceId === record.workspaceId
  );
}

/** Marks the records of a removed workspace retired, at `at`, so they leave first. */
export async function markHostedWorkspaceRetired(
  path: string,
  workspaceId: string,
  at: string,
): Promise<void> {
  await rewriteRecords(path, {
    revise: (record) =>
      record.workspaceId !== workspaceId || record.retiredAt !== undefined
        ? record
        : { ...record, retiredAt: at },
  });
}

/** Every kept record of a workspace, in record order: its lead's, its readers', and its members'. */
export async function hostedLaunchRecordsOf(
  path: string,
  workspaceId: string,
): Promise<HostedLaunchRecord[]> {
  return (await readHostedLaunchRecords(path)).filter(
    (record) => record.workspaceId === workspaceId,
  );
}

/** The newest record of a provider's session, or null when Lervo did not prepare it. */
export async function hostedLaunchOfSession(
  path: string,
  provider: string,
  sessionId: string,
): Promise<HostedLaunchRecord | null> {
  const records = await readHostedLaunchRecords(path);
  return (
    records.findLast((record) => record.provider === provider && record.sessionId === sessionId) ??
    null
  );
}

/** The newest record of a session, whatever its provider, or null. */
export async function latestHostedLaunchOfSession(
  path: string,
  sessionId: string,
): Promise<HostedLaunchRecord | null> {
  return (
    (await readHostedLaunchRecords(path)).findLast((record) => record.sessionId === sessionId) ??
    null
  );
}

/** The workspaces of every kept record. */
export async function hostedWorkspaceIds(path: string): Promise<Set<string>> {
  return new Set((await readHostedLaunchRecords(path)).map((record) => record.workspaceId));
}

/** The branch of each workspace of `projectId` that a kept record names and that is not retired. */
export async function projectWorkspaceBranches(
  path: string,
  projectId: string,
): Promise<Map<string, string>> {
  const branches = new Map<string, string>();
  for (const record of await readHostedLaunchRecords(path))
    if (record.projectId === projectId && record.access !== "read")
      if (record.retiredAt === undefined) branches.set(record.workspaceId, record.branch);
      else branches.delete(record.workspaceId);
  return branches;
}

/** The sessions of every kept record. */
export async function hostedLaunchSessions(path: string): Promise<Set<string>> {
  return new Set((await readHostedLaunchRecords(path)).map((record) => record.sessionId));
}

/** The newest record of `workspaceId`'s lead session, or null. Joined agents' records never lead. */
export async function latestHostedLaunch(
  path: string,
  workspaceId: string,
): Promise<HostedLaunchRecord | null> {
  const records = await readHostedLaunchRecords(path);
  return (
    records.findLast((record) => record.workspaceId === workspaceId && record.access !== "read") ??
    null
  );
}

/**
 * Whether a record is its workspace's own writer: a conversation's lead, or a member in its member
 * workspace. A joined agent that reads in the lead's worktree is neither.
 */
export function leadsItsWorkspace(record: HostedLaunchRecord): boolean {
  return record.access === undefined && record.room === undefined;
}

/** Whether `record` is the lead's session of the conversation `workspaceId`. */
export function isConversationLead(record: HostedLaunchRecord, workspaceId: string): boolean {
  return record.workspaceId === workspaceId && leadsItsWorkspace(record);
}

/** The conversation a session takes part in: its member workspace's conversation, or its own. */
export function conversationOf(record: HostedLaunchRecord): string {
  return record.room ?? record.workspaceId;
}
