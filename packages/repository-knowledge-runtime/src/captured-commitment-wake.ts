// The wake of a captured commitment's holder (ADR-0696, "What the gate sees"): a commitment Lervo
// captured from a turn after that turn's `Stop`, with nothing to wait on, reached no gate. It
// becomes its holder's next turn, once per item version, so the holder's next `Stop` decides it.
// This decides which commitments wake, or wake again when no delivery of their recorded wake was
// confirmed; it records and delivers nothing.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";

import { closeFulfilledCommitments, type AnchorCheck } from "./agent-memory-closure.js";
import { readAgentMemory, type AgentMemoryEvidenceCheck } from "./agent-memory-store.js";
import { agentMemoryWritable } from "./knowledge-store-writability.js";

/** A captured version older than this, never woken, is left to the holder's next `Stop`. */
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

/** A wake's identity: the item and the version it woke. */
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

/** The wakes already recorded, by `wakeKey`: those a delivery confirmed, and all of them. */
export interface RecordedWakes {
  readonly confirmed: ReadonlySet<string>;
  readonly recorded: ReadonlySet<string>;
}

/**
 * The open commitments whose holders wake, or wake again: each one Lervo captured from a turn
 * (`turn_capture`), waiting on nothing, at a version no confirmed delivery names. A version not yet
 * recorded wakes only within the window; one recorded but not confirmed, as after a restart between
 * the record and the delivery, stays until its commitment closes or changes. A commitment the agent
 * recorded itself was in front of its own `Stop` gate, and one with a wait is event resume's (a
 * forge event) or the room router's (an answer). With `close`, a commitment whose own close already
 * holds, such as a merge that landed, becomes a result first, as at the gate, so its holder is not
 * woken for done work; a close that could not be checked closes nothing.
 */
export async function capturedWakes(
  storage: KnowledgeStoreStorage,
  wakes: RecordedWakes,
  now: Date,
  close?: CapturedWakeClose,
): Promise<CapturedWakes> {
  try {
    if (!agentMemoryWritable(storage)) return { status: "off" };
    const first = await waking(storage, wakes, now);
    if (first === null || first.length === 0 || close === undefined)
      return first === null ? { status: "unreadable" } : { status: "read", waking: first };
    await closeFulfilledCommitments({ storage, ...close, now }).catch(() => 0);
    const after = await waking(storage, wakes, now);
    return after === null ? { status: "unreadable" } : { status: "read", waking: after };
  } catch {
    return { status: "unreadable" };
  }
}

/** The commitments that wake, or null when a memory item does not read. */
async function waking(
  storage: KnowledgeStoreStorage,
  wakes: RecordedWakes,
  now: Date,
): Promise<CapturedCommitment[] | null> {
  const { entries, unreadable } = await readAgentMemory(storage, null);
  if (unreadable.length > 0) return null;
  return entries.flatMap(({ itemId, contentHash, entry }) => {
    const key = wakeKey({ itemId, contentHash });
    const due =
      wakes.recorded.has(key) ||
      now.getTime() - Date.parse(entry.recordedAt) < CAPTURED_WAKE_WINDOW_MS;
    return entry.kind === "commitment" &&
      entry.source.origin === "turn_capture" &&
      (entry.waitsOn ?? null) === null &&
      due &&
      !wakes.confirmed.has(key)
      ? [
          {
            itemId,
            agentId: entry.agentId,
            workspaceId: entry.workspaceId,
            subject: entry.subject,
            contentHash,
          },
        ]
      : [];
  });
}
