import { createHash } from "node:crypto";

import type { HostedLaunch } from "@lervo/adapter-contract";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { noteHostedLaunchEvictions } from "./hosted-launch-evictions.js";
import {
  conversationOf,
  isConversationLead,
  isHostedLaunchRecord,
  leadsItsWorkspace,
  type HostedLaunchRecord,
} from "./hosted-launch-record.js";
import { HOSTED_LAUNCH_RECORD_LIMIT, hostedLaunchRecordsPath } from "./hosted-launch-place.js";
import { noteHostedLaunchRestore } from "./hosted-launch-restores.js";
import { restoredRecords, restoreOf, type ReplacedFile } from "./hosted-launch-restoration.js";
import { retainRecords } from "./hosted-launch-retention.js";
import { unreadFile } from "./hosted-launch-set-aside.js";
import { withPrivateFileLock } from "./private-file-lock.js";
import type { ContinuedSessions } from "./session-lineage.js";
import type { HostedWorkspaceBase } from "./workspace-base.js";

export type { HostedWorkspaceBase };
export {
  conversationOf,
  HOSTED_LAUNCH_RECORD_LIMIT,
  hostedLaunchRecordsPath,
  isConversationLead,
  isHostedLaunchRecord,
  leadsItsWorkspace,
};
export type { HostedLaunchRecord };

export const HOSTED_LAUNCH_FILE_BYTES = 1024 * 1024;

/** What removing a workspace reads of its launch record: which one it is, and where it belongs. */
export type HostedPlace = Pick<
  HostedLaunchRecord,
  "workspaceId" | "projectId" | "branch" | "room" | "parent"
>;

/** A digest of the launch's program and arguments; the arguments may hold the instruction. */
export function launchArgumentDigest(launch: HostedLaunch): string {
  const hash = createHash("sha256").update(JSON.stringify([launch.program, ...launch.arguments]));
  return `sha256:${hash.digest("hex")}`;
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
  return withoutContinued(await wellFormedRecords(path));
}

/**
 * The sessions other sessions continue (ADR-0821), which {@link readHostedLaunchRecords} leaves
 * out. A choice by who worked last needs them, because their work is their successor's. Where two
 * sessions continue one, the record written last names the successor.
 */
export async function readContinuedSessions(path: string): Promise<ContinuedSessions> {
  const records = await wellFormedRecords(path);
  const marked = records.flatMap(({ sessionId, continuedBy }) =>
    continuedBy === undefined ? [] : [[sessionId, continuedBy] as const],
  );
  const naming = records.flatMap(({ sessionId, continues }) =>
    continues === undefined ? [] : [[continues, sessionId] as const],
  );
  return new Map([...marked, ...naming]);
}

/** Every well-formed record, a continued session's too. */
async function wellFormedRecords(path: string): Promise<HostedLaunchRecord[]> {
  const file = await readHostedLaunchFile(path, "kept");
  if (file.status === "read") return file.entries.filter(isHostedLaunchRecord);
  if (file.status === "absent") return [];
  const unread = await unreadFile(path).catch(() => null);
  return unread === null ? [] : restoredRecords(unread.text);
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
): Promise<{ entries: readonly unknown[]; since: string | null; replaced?: ReplacedFile }> {
  let file = await readHostedLaunchFile(path, "kept");
  if (file.status === "unreadable") {
    const unread = await unreadFile(path);
    // The first read may have failed for a moment only.
    file = await readHostedLaunchFile(path, "kept");
    if (file.status === "unreadable") {
      const keptPath = await unread.setAside();
      const records = restoredRecords(unread.text);
      return { entries: records, since: at, replaced: { keptPath, text: unread.text, records } };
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
    const { entries, since, replaced } = await readForRewrite(path, at);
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
    if (replaced !== undefined)
      await noteHostedLaunchRestore(path, replaced.keptPath, await restoreOf(path, replaced));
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

/** The records' file did not read, and what still reads of it names no such session. */
const HOSTED_LAUNCHES_UNREADABLE = "hosted_launches_unreadable";

/**
 * As {@link latestHostedLaunchOfSession}, for a caller that must not take an unread record for a
 * missing one: it throws when the session has no record in a file that does not read as a whole.
 */
export async function readLaunchOfSession(
  path: string,
  sessionId: string,
): Promise<HostedLaunchRecord | null> {
  const launch = await latestHostedLaunchOfSession(path, sessionId);
  if (launch === null && (await readHostedLaunchFile(path)).status === "unreadable")
    throw Object.assign(new Error("The hosted launch records could not be read."), {
      code: HOSTED_LAUNCHES_UNREADABLE,
    });
  return launch;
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
