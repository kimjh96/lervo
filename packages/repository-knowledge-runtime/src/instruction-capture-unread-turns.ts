import { OWNER_TURN_RETENTION_MILLISECONDS } from "./instruction-capture-owner-turn.js";
import {
  INSTRUCTION_CAPTURE_ROOT,
  readPrivate,
  writePrivate,
} from "./instruction-capture-private-file.js";

/**
 * The owner's messages that left the full capture queue before Lervo read them for rules
 * (ADR-1006). Only their number is kept, never the text; it shows after the last one for as long as
 * an owner turn is kept for an agent to quote.
 */
const FILE = "unread-owner-turns.json";

export interface UnreadOwnerTurns {
  readonly count: number;
  readonly since: string;
  readonly lastAt: string;
}

function valid(value: unknown): value is UnreadOwnerTurns {
  const turns = value as Partial<UnreadOwnerTurns> | null;
  return (
    typeof turns === "object" &&
    turns !== null &&
    Number.isSafeInteger(turns.count) &&
    turns.count! > 0 &&
    typeof turns.since === "string" &&
    typeof turns.lastAt === "string" &&
    Number.isFinite(Date.parse(turns.lastAt))
  );
}

/** The number still shown, or null when no message left the queue unread in that time. */
export async function readUnreadOwnerTurns(
  repositoryRoot: string,
  now: Date,
): Promise<UnreadOwnerTurns | null> {
  const turns = await readPrivate(repositoryRoot, INSTRUCTION_CAPTURE_ROOT, FILE);
  if (!valid(turns)) return null;
  return now.getTime() - Date.parse(turns.lastAt) < OWNER_TURN_RETENTION_MILLISECONDS
    ? turns
    : null;
}

/** Adds `count` more. Two at the same moment may count as one: the number is only for the list. */
export async function countUnreadOwnerTurns(
  repositoryRoot: string,
  count: number,
  now: Date,
): Promise<void> {
  const before = await readUnreadOwnerTurns(repositoryRoot, now);
  const at = now.toISOString();
  await writePrivate(repositoryRoot, INSTRUCTION_CAPTURE_ROOT, FILE, {
    count: (before?.count ?? 0) + count,
    since: before?.since ?? at,
    lastAt: at,
  });
}
