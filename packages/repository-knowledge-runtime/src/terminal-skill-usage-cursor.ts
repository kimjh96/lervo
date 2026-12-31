import { resolve } from "node:path";

import type { OutboxStore } from "@lervo/storage-contract";

import { readPrivateJsonFile, writePrivateJsonFile } from "./private-state-file.js";
import {
  isTerminalSkillUsageTally,
  type TerminalSkillUsageTally,
} from "./terminal-skill-usage-tally.js";

export const TERMINAL_SKILL_USAGE_CURSOR_PATH =
  ".lervo/state/knowledge/terminal-skills/usage-cursor.json";

/** Raise it when what the tally counts changes: a kept tally is added to, never counted again. */
const CURSOR_VERSION = 2;
/** Far above 30 days of hours for the skills a repository installs. */
const MAXIMUM_CURSOR_BYTES = 8 * 1024 * 1024;

/**
 * Where the last usage projection stood. `sourceKey` names its inputs (ADR-0597). `tally` counts
 * every skill event up to `last`, so the next refresh reads only the events after it.
 */
export interface TerminalSkillUsageCursor {
  sourceKey: string;
  last: { seq: number; eventId: string } | null;
  tally: TerminalSkillUsageTally;
}

function validCursor(value: unknown): value is TerminalSkillUsageCursor {
  const cursor = value as (Partial<TerminalSkillUsageCursor> & { schemaVersion?: unknown }) | null;
  return (
    cursor !== null &&
    typeof cursor === "object" &&
    cursor.schemaVersion === CURSOR_VERSION &&
    typeof cursor.sourceKey === "string" &&
    (cursor.last === null ||
      (typeof cursor.last === "object" &&
        Number.isSafeInteger(cursor.last.seq) &&
        cursor.last.seq > 0 &&
        typeof cursor.last.eventId === "string")) &&
    isTerminalSkillUsageTally(cursor.tally)
  );
}

/** The saved cursor, or null when it is missing, invalid, or its last event is not in this log. */
export async function readTerminalSkillUsageCursor(
  root: string,
  events: Pick<OutboxStore, "get">,
): Promise<TerminalSkillUsageCursor | null> {
  const read = await readPrivateJsonFile(
    resolve(root, TERMINAL_SKILL_USAGE_CURSOR_PATH),
    MAXIMUM_CURSOR_BYTES,
  );
  if (read.status !== "read" || !validCursor(read.value)) return null;
  const { last } = read.value;
  if (last !== null && events.get(last.eventId)?.seq !== last.seq) return null;
  return read.value;
}

export async function writeTerminalSkillUsageCursor(
  root: string,
  cursor: TerminalSkillUsageCursor,
): Promise<void> {
  await writePrivateJsonFile(resolve(root, TERMINAL_SKILL_USAGE_CURSOR_PATH), {
    schemaVersion: CURSOR_VERSION,
    ...cursor,
  });
}
