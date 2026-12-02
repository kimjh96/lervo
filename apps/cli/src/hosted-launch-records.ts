import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";

import type { HostedConversationMode, HostedLaunch } from "@lervo/adapter-contract";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";
import { defaultRepositoryRegistryPath } from "@lervo/repository-registry";

import { noteHostedLaunchEvictions } from "./hosted-launch-evictions.js";
import { retainRecords } from "./hosted-launch-retention.js";
import { isSweptMark, type SweptMark } from "./swept-mark.js";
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
   * Absent when the project hooks every event.
   */
  terminalHooks?: { events: string[]; via: "launcher" | "cli" };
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
  /** The conversation sweep's own mark (ADR-0695), apart from the owner's `retiredAt`. */
  swept?: SweptMark;
}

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
    (record.access === undefined || record.access === "read") &&
    (record.room === undefined || typeof record.room === "string") &&
    (record.parent === undefined || typeof record.parent === "string") &&
    (record.questions === undefined || record.questions === true) &&
    (record.retiredAt === undefined || typeof record.retiredAt === "string") &&
    (record.swept === undefined || isSweptMark(record.swept))
  );
}

async function readRecords(path: string): Promise<HostedLaunchRecord[]> {
  const file = await readPrivateJsonFile(path, HOSTED_LAUNCH_FILE_BYTES);
  if (file.status !== "read") return [];
  const records = (file.value as { records?: unknown }).records;
  return Array.isArray(records) ? records.filter(isHostedLaunchRecord) : [];
}

/** Every kept record, oldest first; it throws when the file is there and cannot be read. */
export async function everyHostedLaunch(path: string): Promise<HostedLaunchRecord[]> {
  const file = await readPrivateJsonFile(path, HOSTED_LAUNCH_FILE_BYTES);
  if (file.status === "absent") return [];
  const records =
    file.status === "read" ? (file.value as { records?: unknown } | null)?.records : null;
  if (!Array.isArray(records)) throw new Error("The hosted launch records could not be read.");
  return records.filter(isHostedLaunchRecord);
}

/** The newest record of any session of `agentId`, or null when it has none. */
export async function latestHostedLaunchOfAgent(
  path: string,
  agentId: string,
): Promise<HostedLaunchRecord | null> {
  return (await readRecords(path)).findLast((record) => record.agentId === agentId) ?? null;
}

/**
 * The conversations `agentId` leads, by workspace ID, newest first: those whose launch records name
 * it with write access. A joined agent's read-access records and a member's workspace in another
 * agent's conversation (ADR-0661) are not its own conversations.
 */
export async function conversationsLedBy(path: string, agentId: string): Promise<string[]> {
  const led = (await readRecords(path)).filter(
    (record) => record.agentId === agentId && leadsItsWorkspace(record),
  );
  return [...new Set(led.map((record) => record.workspaceId).reverse())];
}

/** The kept records of conversations `agentId` started (Lervo ADE rooms, slice 2). */
export async function conversationsStartedBy(
  path: string,
  agentId: string,
): Promise<HostedLaunchRecord[]> {
  return (await readRecords(path)).filter((record) => record.startedBy === agentId);
}

/** The time a record places its conversation in the list (`listedAt`, or its launch). */
export function listedTime(record: HostedLaunchRecord): string {
  return record.listedAt ?? record.preparedAt;
}

/**
 * Rewrites the records under the file's lock, keeping at most the bound (`retainRecords`), and
 * notes each record an open conversation lost to it.
 */
async function rewriteRecords(
  path: string,
  change: (records: HostedLaunchRecord[]) => HostedLaunchRecord[] | Promise<HostedLaunchRecord[]>,
): Promise<void> {
  await withPrivateFileLock(path, async () => {
    const { kept, evicted } = retainRecords(
      await change(await readRecords(path)),
      HOSTED_LAUNCH_RECORD_LIMIT,
    );
    await writePrivateJsonFile(path, { schemaVersion: 1, records: kept });
    const at = new Date().toISOString();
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

/** Rewrites every record under the file's lock and bound, for the sweep's marks (ADR-0695). */
export const rewriteHostedLaunchRecords = rewriteRecords;

/** Adds `record`, keeping at most `HOSTED_LAUNCH_RECORD_LIMIT` records. */
export async function recordHostedLaunch(path: string, record: HostedLaunchRecord): Promise<void> {
  await rewriteRecords(path, (records) => [...records, record]);
}

/** Marks the records of a removed workspace retired, at `at`, so they leave first. */
export async function markHostedWorkspaceRetired(
  path: string,
  workspaceId: string,
  at: string,
): Promise<void> {
  await rewriteRecords(path, (records) =>
    records.map((record) =>
      record.workspaceId !== workspaceId || record.retiredAt !== undefined
        ? record
        : { ...record, retiredAt: at },
    ),
  );
}

/** Every kept record of a workspace, in record order: its lead's, its readers', and its members'. */
export async function hostedLaunchRecordsOf(
  path: string,
  workspaceId: string,
): Promise<HostedLaunchRecord[]> {
  return (await readRecords(path)).filter((record) => record.workspaceId === workspaceId);
}

/** The newest record of a provider's session, or null when Lervo did not prepare it. */
export async function hostedLaunchOfSession(
  path: string,
  provider: string,
  sessionId: string,
): Promise<HostedLaunchRecord | null> {
  const records = await readRecords(path);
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
  return (await readRecords(path)).findLast((record) => record.sessionId === sessionId) ?? null;
}

/** The workspaces of every kept record. */
export async function hostedWorkspaceIds(path: string): Promise<Set<string>> {
  return new Set((await readRecords(path)).map((record) => record.workspaceId));
}

/** The branch of each workspace of `projectId` that a kept record names and that is not retired. */
export async function projectWorkspaceBranches(
  path: string,
  projectId: string,
): Promise<Map<string, string>> {
  const branches = new Map<string, string>();
  for (const record of await readRecords(path))
    if (record.projectId === projectId && record.access !== "read")
      if (record.retiredAt === undefined && record.swept?.state !== "retired")
        branches.set(record.workspaceId, record.branch);
      else branches.delete(record.workspaceId);
  return branches;
}

/** The sessions of every kept record. */
export async function hostedLaunchSessions(path: string): Promise<Set<string>> {
  return new Set((await readRecords(path)).map((record) => record.sessionId));
}

/** The newest record of `workspaceId`'s lead session, or null. Joined agents' records never lead. */
export async function latestHostedLaunch(
  path: string,
  workspaceId: string,
): Promise<HostedLaunchRecord | null> {
  const records = await readRecords(path);
  return (
    records.findLast((record) => record.workspaceId === workspaceId && record.access !== "read") ??
    null
  );
}

/**
 * Whether a record is its workspace's own writer: a conversation's lead, or a member in its member
 * workspace. A joined agent that reads in the lead's worktree is neither.
 */
function leadsItsWorkspace(record: HostedLaunchRecord): boolean {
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

/**
 * The newest record of each agent's session in the conversation `workspaceId`: its lead's, then
 * each member's, in the order the agents joined. A member's record names its own workspace and
 * the conversation as `room` (ADR-0661). A conversation started without agents has none.
 */
export async function roomSessionRecords(
  path: string,
  workspaceId: string,
): Promise<HostedLaunchRecord[]> {
  const newest = new Map<string, HostedLaunchRecord>();
  for (const record of await readRecords(path))
    if (conversationOf(record) === workspaceId && record.agentId !== undefined) {
      // A re-inserted key keeps its first place, so an agent stays where it joined.
      newest.set(record.agentId, record);
    }
  return [...newest.values()].sort(
    (a, b) =>
      Number(!isConversationLead(a, workspaceId)) - Number(!isConversationLead(b, workspaceId)),
  );
}

/**
 * Every session each agent has in the conversation `workspaceId`, oldest first by the session's
 * newest record, so an agent's last session is the one {@link roomSessionRecords} names. An agent
 * gains a second session when it joins again, such as after its member worktree was removed.
 */
export async function roomSessionsByAgent(
  path: string,
  workspaceId: string,
): Promise<Map<string, string[]>> {
  const sessions = new Map<string, string[]>();
  for (const record of await readRecords(path)) {
    if (conversationOf(record) !== workspaceId || record.agentId === undefined) continue;
    const others = (sessions.get(record.agentId) ?? []).filter((id) => id !== record.sessionId);
    sessions.set(record.agentId, [...others, record.sessionId]);
  }
  return sessions;
}

/**
 * The newest record of each session `agentId` has in the conversation `workspaceId`, oldest
 * first, so the last is the one {@link roomSessionRecords} names.
 */
export async function agentSessionRecords(
  path: string,
  workspaceId: string,
  agentId: string,
): Promise<HostedLaunchRecord[]> {
  const newest = new Map<string, HostedLaunchRecord>();
  for (const record of await readRecords(path))
    if (conversationOf(record) === workspaceId && record.agentId === agentId) {
      // A session prepared again moves to the end.
      newest.delete(record.sessionId);
      newest.set(record.sessionId, record);
    }
  return [...newest.values()];
}

/** The member workspaces of the conversation `workspaceId`, by their own workspace IDs. */
export async function memberWorkspacesOf(path: string, workspaceId: string): Promise<string[]> {
  return [
    ...new Set(
      (await readRecords(path))
        .filter((record) => record.room === workspaceId)
        .map((record) => record.workspaceId),
    ),
  ];
}

/** Every session the kept records name for `workspaceId`, oldest first. */
export async function hostedSessionsOfWorkspace(
  path: string,
  workspaceId: string,
): Promise<string[]> {
  return [
    ...new Set(
      (await readRecords(path))
        .filter((record) => record.workspaceId === workspaceId)
        .map((record) => record.sessionId),
    ),
  ];
}

/**
 * The newest lead record of each sub-conversation of `workspaceId` (ADR-0666), newest first: the
 * conversations its agents started from it.
 */
export async function subConversationsOf(
  path: string,
  workspaceId: string,
): Promise<HostedLaunchRecord[]> {
  const newest = new Map<string, HostedLaunchRecord>();
  for (const record of await readRecords(path))
    if (record.parent === workspaceId && leadsItsWorkspace(record))
      newest.set(record.workspaceId, record);
  return [...newest.values()].reverse();
}
