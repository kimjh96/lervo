// The wake of a captured commitment's holder (ADR-0696, "What the gate sees"): a commitment Lervo
// captured from a turn after that turn's `Stop`, with nothing to wait on, reached no gate. It
// becomes its holder's next turn, once per item version, so the holder's next `Stop` decides it.
// This decides which commitments wake; it records and delivers nothing.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";

import {
  agentMemorySaidAt,
  parseAgentMemoryEntry,
  type AgentMemoryEntry,
} from "@lervo/repository-knowledge";

import { closeFulfilledCommitments, type AnchorCheck } from "./agent-memory-closure.js";
import { readAgentMemory, type AgentMemoryEvidenceCheck } from "./agent-memory-store.js";
import { readKnowledgeContent, readKnowledgeStore } from "./knowledge-store.js";
import { agentMemoryWritable } from "./knowledge-store-writability.js";

/** A commitment whose turn ended longer ago than this is left to the holder's next `Stop` and session start. */
export const CAPTURED_WAKE_WINDOW_MS = 24 * 3_600_000;

/** A commitment version whose holder is woken. */
export interface CapturedCommitment {
  readonly itemId: string;
  readonly agentId: string;
  /** The conversation the turn it came from ran in, where its holder's session works. */
  readonly workspaceId: string | null;
  readonly subject: string;
  /** The version: a later version of the same item may wake its holder again. */
  readonly contentHash: string;
}

/** A recorded wake: the item and the version it woke. */
export interface WokenCommitmentRecord {
  readonly itemId: string;
  readonly contentHash: string;
}

export type CapturedWakes =
  /** The store writes below schema 21: there is no memory, so nothing wakes. */
  | { readonly status: "off" }
  /** The store, or a memory item in it, could not be read. */
  | { readonly status: "unreadable" }
  | { readonly status: "read"; readonly waking: readonly CapturedCommitment[] };

/** A wake's identity across decisions: its item and version. */
export const wakeKey = (commitment: WokenCommitmentRecord) =>
  `${commitment.itemId}@${commitment.contentHash}`;

/** The checks a commitment's own close is read with, as at the gate. */
export interface CapturedWakeClose {
  readonly checkAnchors: AnchorCheck;
  readonly checkEvidence: AgentMemoryEvidenceCheck;
}

/**
 * The open commitments whose holders wake: each one Lervo captured from a turn (`turn_capture`)
 * within the window, waiting on nothing, at a version no recorded wake names. An item a turn's
 * gate already ended `unfinished` (`unfinished`, by item ID, the latest such end) wakes no one at
 * any version until a later version leaves the actionable state: done, waited, handed, withdrawn,
 * or no longer a commitment. A holder whose turn ran meets it at that turn's `Stop`, and a woken
 * turn whose reply restates the work, captured again as a new version, does not wake it again. A commitment the
 * agent recorded itself was in front of its own `Stop` gate, and one with a wait is event
 * resume's (a forge event) or the room router's (an answer). With `close`, a commitment whose own
 * close already holds, such as a merge that landed, becomes a result first, as at the gate, so its
 * holder is not woken for done work; a close that could not be checked closes nothing.
 */
export async function capturedWakes(
  storage: KnowledgeStoreStorage,
  woken: ReadonlySet<string>,
  now: Date,
  close?: CapturedWakeClose,
  unfinished: ReadonlyMap<string, number> = new Map(),
): Promise<CapturedWakes> {
  try {
    if (!agentMemoryWritable(storage)) return { status: "off" };
    const first = await waking(storage, woken, now, unfinished);
    if (first === null || first.length === 0 || close === undefined)
      return first === null ? { status: "unreadable" } : { status: "read", waking: first };
    await closeFulfilledCommitments({ storage, ...close, now }).catch(() => 0);
    const after = await waking(storage, woken, now, unfinished);
    return after === null ? { status: "unreadable" } : { status: "read", waking: after };
  } catch {
    return { status: "unreadable" };
  }
}

/** The commitments that wake, or null when a memory item does not read. */
async function waking(
  storage: KnowledgeStoreStorage,
  woken: ReadonlySet<string>,
  now: Date,
  unfinished: ReadonlyMap<string, number>,
): Promise<CapturedCommitment[] | null> {
  const { entries, unreadable } = await readAgentMemory(storage, null);
  if (unreadable.length > 0) return null;
  const candidates = entries.flatMap(({ itemId, contentHash, entry }) =>
    entry.kind === "commitment" &&
    entry.source.origin === "turn_capture" &&
    (entry.waitsOn ?? null) === null &&
    now.getTime() - agentMemorySaidAt(entry) < CAPTURED_WAKE_WINDOW_MS &&
    !woken.has(wakeKey({ itemId, contentHash }))
      ? [
          {
            itemId,
            agentId: entry.agentId,
            workspaceId: entry.workspaceId,
            subject: entry.subject,
            contentHash,
          },
        ]
      : [],
  );
  const wake: CapturedCommitment[] = [];
  for (const candidate of candidates) {
    const endedAt = unfinished.get(candidate.itemId);
    if (endedAt === undefined || (await leftActionableSince(storage, candidate.itemId, endedAt)))
      wake.push(candidate);
  }
  return wake;
}

/** An actionable commitment: one that waits on nothing. */
const actionable = (entry: AgentMemoryEntry) =>
  entry.kind === "commitment" && (entry.waitsOn ?? null) === null;

/**
 * Whether a version of the item recorded after `since` left the actionable state; throws when a
 * version does not read, so the look counts the store as unreadable.
 */
async function leftActionableSince(
  storage: KnowledgeStoreStorage,
  itemId: string,
  since: number,
): Promise<boolean> {
  const versions = readKnowledgeStore(storage).history.get(itemId) ?? [];
  for (const change of [...versions].reverse()) {
    if (change.contentHash === null) return true;
    const entry = parseAgentMemoryEntry(await readKnowledgeContent(storage, change.contentHash));
    if (entry === null) throw new Error("An agent memory version does not read.");
    if (Date.parse(entry.recordedAt) <= since) return false;
    if (!actionable(entry)) return true;
  }
  return false;
}
