// The turns that ended unchecked and left no wait for the resident (ADR-0981). The waits file is
// host-local, so what keeps it from being written says nothing about the repository's own state:
// the turn is kept there, and the attention report shows it (unchecked-turn-attention.ts).
import { resolve } from "node:path";

import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { claimCheckoutRoots } from "./claim-checkout-roots.js";
import { withPrivateFileLock } from "./private-file-lock.js";

/** One private record per repository, beside the other terminal integration records. */
export const UNCHECKED_TURNS = ".lervo/state/terminal-integration/unchecked-turns.json";
/** A turn that could not be kept here, when the failure has no code of its own (ADR-0981). */
export const UNCHECKED_TURN_UNRECORDED = "unchecked_turn_unrecorded";
/** The record exists and does not read, so which turns it holds is unknown. */
const UNCHECKED_TURNS_UNREADABLE = "unchecked_turns_unreadable";
/** The turns kept at once; the oldest is dropped past it. */
const TURN_LIMIT = 64;
/** How long a turn stays when its session never ends another one. */
const TURN_KEPT_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_FILE_BYTES = 256 * 1024;

/** One session's turn that ended with its changes unchecked and no wait recorded. */
export interface UncheckedTurn {
  readonly sessionId: string;
  /** The checkout whose changes are unchecked. */
  readonly path: string;
  /** Why the check could not run. */
  readonly code: string;
  /** Why its wait could not be written. */
  readonly unrecorded: string;
  readonly recordedAt: string;
}

/** What the record holds; one that exists and does not read is never read as no turn. */
export type UncheckedTurnsReading =
  | { readonly status: "read"; readonly turns: readonly UncheckedTurn[] }
  | { readonly status: "unreadable" };

const TEXT_FIELDS = ["sessionId", "path", "code", "unrecorded", "recordedAt"] as const;

function isTurn(value: unknown): value is UncheckedTurn {
  const turn = value as Record<string, unknown> | null;
  return (
    typeof turn === "object" &&
    turn !== null &&
    TEXT_FIELDS.every((field) => typeof turn[field] === "string") &&
    !Number.isNaN(Date.parse(String(turn.recordedAt)))
  );
}

/** The kept turns of the repository at `root` that are at most seven days old, oldest first. */
export async function readUncheckedTurns(root: string, now: Date): Promise<UncheckedTurnsReading> {
  const file = await readPrivateJsonFile(resolve(root, UNCHECKED_TURNS), MAX_FILE_BYTES);
  if (file.status === "absent") return { status: "read", turns: [] };
  const turns = file.status === "read" ? (file.value as { turns?: unknown } | null)?.turns : null;
  if (!Array.isArray(turns) || !turns.every(isTurn)) return { status: "unreadable" };
  return {
    status: "read",
    turns: turns.filter((turn) => now.getTime() - Date.parse(turn.recordedAt) < TURN_KEPT_MS),
  };
}

function writeTurns(root: string, turns: readonly UncheckedTurn[]): Promise<void> {
  return writePrivateJsonFile(resolve(root, UNCHECKED_TURNS), { schemaVersion: 1, turns });
}

/**
 * Keeps a turn that ended unchecked with no wait, replacing an earlier one of its session. It throws
 * when the repository cannot be found or its record cannot be written, and when the record does not
 * read: writing over it would turn the unknown turns it holds into none.
 */
export async function keepUncheckedTurn(
  workingDirectory: string,
  turn: Pick<UncheckedTurn, "sessionId" | "code" | "unrecorded">,
  now: Date,
): Promise<void> {
  const roots = await claimCheckoutRoots(workingDirectory);
  if (roots === null) throw new Error("No Lervo project contains the turn's directory.");
  await withPrivateFileLock(resolve(roots.evidenceRoot, UNCHECKED_TURNS), async () => {
    const reading = await readUncheckedTurns(roots.evidenceRoot, now);
    if (reading.status === "unreadable")
      throw Object.assign(new Error("The record of unchecked turns does not read."), {
        code: UNCHECKED_TURNS_UNREADABLE,
      });
    await writeTurns(
      roots.evidenceRoot,
      [
        ...reading.turns.filter((item) => item.sessionId !== turn.sessionId),
        { ...turn, path: roots.executionRoot, recordedAt: now.toISOString() },
      ].slice(-TURN_LIMIT),
    );
  });
}

/**
 * Drops the session's kept turn, since a later turn end was checked. A session without one, as
 * nearly every `Stop` is, reads the file and takes no lock.
 */
export async function clearUncheckedTurn(
  workingDirectory: string,
  sessionId: string,
  now: Date,
): Promise<void> {
  const roots = await claimCheckoutRoots(workingDirectory);
  if (roots === null) return;
  const holds = (reading: UncheckedTurnsReading) =>
    reading.status === "read" && reading.turns.some((turn) => turn.sessionId === sessionId);
  if (!holds(await readUncheckedTurns(roots.evidenceRoot, now))) return;
  await withPrivateFileLock(resolve(roots.evidenceRoot, UNCHECKED_TURNS), async () => {
    const reading = await readUncheckedTurns(roots.evidenceRoot, now);
    if (reading.status !== "read" || !holds(reading)) return;
    await writeTurns(
      roots.evidenceRoot,
      reading.turns.filter((turn) => turn.sessionId !== sessionId),
    );
  });
}
