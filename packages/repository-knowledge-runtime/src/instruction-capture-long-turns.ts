import {
  INSTRUCTION_CAPTURE_ROOT,
  MAXIMUM_PRIVATE_RECORD_BYTES,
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
export const LONG_OWNER_TURNS_PATH = `${INSTRUCTION_CAPTURE_ROOT}/${FILE}`;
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

function isCount(value: unknown): value is LongOwnerTurnCount {
  const entry = value as Partial<LongOwnerTurnCount> | null;
  return (
    typeof entry === "object" &&
    entry !== null &&
    Number.isSafeInteger(entry.count) &&
    entry.count! > 0 &&
    Number.isSafeInteger(entry.largestBytes) &&
    entry.largestBytes! > 0 &&
    typeof entry.since === "string" &&
    typeof entry.lastAt === "string" &&
    Number.isFinite(Date.parse(entry.lastAt))
  );
}

type StoredLongOwnerTurns = { readonly [K in LongOwnerTurnKind]?: LongOwnerTurnCount | null };

function isStored(value: unknown): value is StoredLongOwnerTurns {
  const stored = value as StoredLongOwnerTurns | null;
  return (
    typeof stored === "object" &&
    stored !== null &&
    [stored.unkept, stored.unassessed].every((entry) => entry == null || isCount(entry))
  );
}

const shown = (entry: LongOwnerTurnCount | null | undefined, now: Date) =>
  entry != null && now.getTime() - Date.parse(entry.lastAt) < SHOWN_MILLISECONDS ? entry : null;

/** The counts still shown; `null` when neither is. A damaged file is moved aside whole first. */
export async function readLongOwnerTurns(
  repositoryRoot: string,
  now: Date,
): Promise<LongOwnerTurns | null> {
  const stored = (await readPrivate(
    repositoryRoot,
    INSTRUCTION_CAPTURE_ROOT,
    FILE,
    MAXIMUM_PRIVATE_RECORD_BYTES,
    isStored,
  )) as StoredLongOwnerTurns | null;
  const turns = {
    unkept: shown(stored?.unkept, now),
    unassessed: shown(stored?.unassessed, now),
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
