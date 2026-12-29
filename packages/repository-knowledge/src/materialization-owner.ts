import { lstat } from "node:fs/promises";
import { resolve } from "node:path";

import {
  readJournal,
  transactionRoot,
  type KnowledgeMaterializationJournal,
} from "./materialization-journal.js";
import { RepositoryKnowledgeError } from "./types.js";

/** The only command that may clear an interrupted materialization marker. */
export const KNOWLEDGE_MATERIALIZATION_RECOVERY_COMMAND = "lervo knowledge materialize --recover";

export interface LiveKnowledgeMaterializationOwner {
  state: "live";
  ownerPid: number;
  planId: string;
  phase: KnowledgeMaterializationJournal["phase"];
}

/** `journal` is `unreadable` when the recovery command would refuse the marker's record too. */
export interface InterruptedKnowledgeMaterialization {
  state: "interrupted";
  journal: "readable" | "unreadable";
}

export type KnowledgeMaterializationOwner =
  { state: "none" } | LiveKnowledgeMaterializationOwner | InterruptedKnowledgeMaterialization;

/**
 * The open transaction a process runs inside: the owner started the process, such as a command of
 * the suite that verifies the effect, and waits for it before the transaction can settle.
 */
export interface EnclosingKnowledgeTransaction {
  ownerPid: number;
  planId: string;
}

/** Carries the enclosing transaction to a process its owner starts; the CLI's entry reads it. */
export const ENCLOSING_KNOWLEDGE_TRANSACTION_VARIABLE = "LERVO_KNOWLEDGE_TRANSACTION";

export function formatEnclosingKnowledgeTransaction(value: EnclosingKnowledgeTransaction): string {
  return `${value.ownerPid}:${value.planId}`;
}

/** Null for anything else than the form above, so a malformed value grants nothing. */
export function parseEnclosingKnowledgeTransaction(
  value: string | undefined,
): EnclosingKnowledgeTransaction | null {
  const match = /^([1-9][0-9]{0,9}):([A-Za-z0-9_]{1,128})$/u.exec(value ?? "");
  return match === null ? null : { ownerPid: Number(match[1]), planId: match[2]! };
}

/** Whether a journal is the one its reader runs inside; a stale or foreign identity never is. */
function encloses(
  journal: Pick<KnowledgeMaterializationJournal, "ownerPid" | "planId">,
  enclosing: EnclosingKnowledgeTransaction,
): boolean {
  return journal.ownerPid === enclosing.ownerPid && journal.planId === enclosing.planId;
}

export function runsInsideKnowledgeTransaction(
  owner: KnowledgeMaterializationOwner,
  enclosing: EnclosingKnowledgeTransaction | null | undefined,
): boolean {
  return owner.state === "live" && enclosing != null && encloses(owner, enclosing);
}

/**
 * The open transaction this process owns, for the processes it starts inside it, or null. A journal
 * that is gone or unreadable by the time it is read is another process's: this one's stays while it
 * runs.
 */
export async function ownKnowledgeMaterializationTransaction(input: {
  repositoryRoot: string;
}): Promise<EnclosingKnowledgeTransaction | null> {
  const root = resolve(input.repositoryRoot);
  if (!(await markerPresent(root))) return null;
  const journal = await readJournal(root).catch(() => null);
  return journal?.ownerPid === process.pid
    ? { ownerPid: journal.ownerPid, planId: journal.planId }
    : null;
}

/** A journal owned by the current process is never live to itself: it cannot wait on itself. */
export function materializationOwnerAlive(pid: number): boolean {
  if (pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function markerPresent(root: string): Promise<boolean> {
  try {
    const stat = await lstat(transactionRoot(root));
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new RepositoryKnowledgeError(
        "knowledge_recovery_invalid",
        "The knowledge materialization transaction marker is unsafe.",
      );
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/**
 * Classify the materialization marker without changing it. A journal owned by another running
 * process is `live` and settles on its own; any other marker is `interrupted` and keeps requiring
 * explicit `lervo knowledge materialize --recover`, also when its journal cannot be read.
 */
export async function describeKnowledgeMaterializationOwner(input: {
  repositoryRoot: string;
}): Promise<KnowledgeMaterializationOwner> {
  const root = resolve(input.repositoryRoot);
  if (!(await markerPresent(root))) return { state: "none" };
  let journal: KnowledgeMaterializationJournal;
  try {
    journal = await readJournal(root);
  } catch (error) {
    if (error instanceof RepositoryKnowledgeError && error.code === "knowledge_recovery_not_found")
      return { state: "none" };
    return { state: "interrupted", journal: "unreadable" };
  }
  return materializationOwnerAlive(journal.ownerPid)
    ? { state: "live", ownerPid: journal.ownerPid, planId: journal.planId, phase: journal.phase }
    : { state: "interrupted", journal: "readable" };
}

export async function inspectKnowledgeMaterializationOwner(input: {
  repositoryRoot: string;
}): Promise<"none" | "live" | "interrupted"> {
  return (await describeKnowledgeMaterializationOwner(input)).state;
}

export function liveKnowledgeMaterializationLabel(
  owner: LiveKnowledgeMaterializationOwner,
): string {
  return `process ${owner.ownerPid} (plan ${owner.planId}, phase ${owner.phase})`;
}

/** The refusal for a marker; only an interrupted marker names the recovery command. */
export function knowledgeMaterializationMarkerError(
  owner: LiveKnowledgeMaterializationOwner | Pick<InterruptedKnowledgeMaterialization, "state">,
): RepositoryKnowledgeError {
  return new RepositoryKnowledgeError(
    "knowledge_recovery_required",
    owner.state === "live"
      ? `A live knowledge materialization owned by ${liveKnowledgeMaterializationLabel(owner)} is still running; retry after it settles.`
      : `The previous knowledge materialization transaction was interrupted and must be recovered first: run \`${KNOWLEDGE_MATERIALIZATION_RECOVERY_COMMAND}\`.`,
  );
}

/**
 * Refuses immediately while any marker exists. Background and runtime callers retry on their own
 * schedules; foreground commands wait for a live owner through a materialization settlement.
 */
export async function assertNoKnowledgeMaterializationTransaction(input: {
  repositoryRoot: string;
  /** This process's own transaction by plan, or the one its owner started this process inside. */
  allowedPlanId?: string | EnclosingKnowledgeTransaction;
}): Promise<void> {
  const root = resolve(input.repositoryRoot);
  if (!(await markerPresent(root))) return;
  if (input.allowedPlanId !== undefined) {
    const journal = await readJournal(root);
    const allowed =
      typeof input.allowedPlanId === "string"
        ? { ownerPid: process.pid, planId: input.allowedPlanId }
        : input.allowedPlanId;
    if (encloses(journal, allowed)) return;
  }
  const owner = await describeKnowledgeMaterializationOwner({ repositoryRoot: root });
  if (owner.state === "none") return;
  throw knowledgeMaterializationMarkerError(owner);
}
