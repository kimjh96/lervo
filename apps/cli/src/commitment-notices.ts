// The lines the `Stop` gate leaves for a conversation's lead (ADR-0695 part 1): a turn that ended
// after three refusals with work its agent could still do, and a turn whose gate could not check.
// The hook records one here; the core shows it as a room line when that session's turn finishes.
// Host-local and owner-only, beside the pending sends, and never holding commitment text.
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";

import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { withPrivateFileLock } from "./private-file-lock.js";

/** The notices kept at once; the oldest is dropped past it. */
const NOTICE_LIMIT = 32;
/** How long a notice waits for its turn's end before it is dropped. */
const NOTICE_MS = 60 * 60 * 1000;
const MAX_FILE_BYTES = 256 * 1024;

export interface CommitmentNotice {
  readonly noticeId: string;
  readonly agentId: string;
  /** The conversation whose session's turn ended, or null outside one. */
  readonly workspaceId: string | null;
  readonly code: "commitment_unfinished" | "commitment_gate_unchecked";
  /** The commitments it names; none for a gate that could not read them. */
  readonly itemIds: readonly string[];
  /** For a gate that could not check: why. */
  readonly reason: string | null;
  readonly at: string;
}

const CODES: readonly unknown[] = ["commitment_unfinished", "commitment_gate_unchecked"];

/** Where the notices live: beside the hosted launch records. */
export function commitmentNoticesPath(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "commitment-notices.json");
}

function isNotice(value: unknown): value is CommitmentNotice {
  const notice = value as Partial<CommitmentNotice> | null;
  return (
    typeof notice?.noticeId === "string" &&
    typeof notice.agentId === "string" &&
    (notice.workspaceId === null || typeof notice.workspaceId === "string") &&
    CODES.includes(notice.code) &&
    Array.isArray(notice.itemIds) &&
    notice.itemIds.every((itemId) => typeof itemId === "string") &&
    (notice.reason === null || typeof notice.reason === "string") &&
    typeof notice.at === "string"
  );
}

async function readNotices(path: string, now: Date): Promise<CommitmentNotice[]> {
  const file = await readPrivateJsonFile(path, MAX_FILE_BYTES);
  if (file.status !== "read") return [];
  const notices = (file.value as { notices?: unknown }).notices;
  return (Array.isArray(notices) ? notices.filter(isNotice) : []).filter(
    (notice) => now.getTime() - Date.parse(notice.at) < NOTICE_MS,
  );
}

/** Adds a notice, keeping the newest {@link NOTICE_LIMIT}. */
export function recordCommitmentNotice(
  path: string,
  notice: Omit<CommitmentNotice, "noticeId" | "at">,
  now = new Date(),
): Promise<void> {
  return withPrivateFileLock(path, async () => {
    const notices = [
      ...(await readNotices(path, now)),
      { ...notice, noticeId: randomUUID(), at: now.toISOString() },
    ].slice(-NOTICE_LIMIT);
    await writePrivateJsonFile(path, { schemaVersion: 1, notices });
  });
}

/**
 * Takes the notices of `agentId` in `workspaceId`, oldest first, and drops them from the file, so
 * each is shown once.
 */
export function takeCommitmentNotices(
  path: string,
  agentId: string,
  workspaceId: string | null,
  now = new Date(),
): Promise<CommitmentNotice[]> {
  return withPrivateFileLock(path, async () => {
    const notices = await readNotices(path, now);
    const mine = (notice: CommitmentNotice) =>
      notice.agentId === agentId && notice.workspaceId === workspaceId;
    const taken = notices.filter(mine);
    if (taken.length > 0)
      await writePrivateJsonFile(path, {
        schemaVersion: 1,
        notices: notices.filter((notice) => !mine(notice)),
      });
    return taken;
  });
}
