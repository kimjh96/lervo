import { resolve } from "node:path";

import {
  INSTRUCTION_CAPTURE_ROOT,
  readPrivate,
  writePrivate,
} from "./instruction-capture-private-file.js";

/**
 * The owner's turns that were too long for a part of capture. `unkept`: too long to keep among the
 * owner's turns, so no agent can quote them for a rule. `unassessed`: kept for quoting, but over the
 * bound of one assessment request, so Lervo did not read them for rules itself. Only the number and
 * the largest size are kept, never the text; each count shows for seven days after its last turn.
 */
const FILE = "long-owner-turns.json";
const SHOWN_MILLISECONDS = 7 * 24 * 3_600_000;

export type LongOwnerTurnKind = "unkept" | "unassessed";

export interface LongOwnerTurnCount {
  readonly count: number;
  /** The UTF-8 size of the longest one, in bytes. */
  readonly largestBytes: number;
  readonly since: string;
  readonly lastAt: string;
}

export type LongOwnerTurns = { readonly [K in LongOwnerTurnKind]: LongOwnerTurnCount | null };

function count(value: unknown, now: Date): LongOwnerTurnCount | null {
  const entry = value as Partial<LongOwnerTurnCount> | null | undefined;
  if (
    typeof entry !== "object" ||
    entry === null ||
    !Number.isSafeInteger(entry.count) ||
    entry.count! < 1 ||
    !Number.isSafeInteger(entry.largestBytes) ||
    entry.largestBytes! < 1 ||
    typeof entry.since !== "string" ||
    typeof entry.lastAt !== "string" ||
    !Number.isFinite(Date.parse(entry.lastAt))
  )
    return null;
  return now.getTime() - Date.parse(entry.lastAt) < SHOWN_MILLISECONDS
    ? (entry as LongOwnerTurnCount)
    : null;
}

/** The counts still shown; `null` when neither is. */
export async function readLongOwnerTurns(
  repositoryRoot: string,
  now: Date,
): Promise<LongOwnerTurns | null> {
  const stored = (await readPrivate(resolve(repositoryRoot, INSTRUCTION_CAPTURE_ROOT, FILE))) as {
    unkept?: unknown;
    unassessed?: unknown;
  } | null;
  const turns = {
    unkept: count(stored?.unkept, now),
    unassessed: count(stored?.unassessed, now),
  };
  return turns.unkept === null && turns.unassessed === null ? null : turns;
}

/** Counts one more. Two at the same moment may count as one: the number is only for the list. */
export async function countLongOwnerTurn(
  repositoryRoot: string,
  kind: LongOwnerTurnKind,
  bytes: number,
  now: Date,
): Promise<void> {
  const before = await readLongOwnerTurns(repositoryRoot, now);
  const previous = before?.[kind] ?? null;
  const at = now.toISOString();
  await writePrivate(repositoryRoot, INSTRUCTION_CAPTURE_ROOT, FILE, {
    unkept: before?.unkept ?? null,
    unassessed: before?.unassessed ?? null,
    [kind]: {
      count: (previous?.count ?? 0) + 1,
      largestBytes: Math.max(previous?.largestBytes ?? 0, bytes),
      since: previous?.since ?? at,
      lastAt: at,
    },
  });
}
