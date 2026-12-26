import {
  INSTRUCTION_CAPTURE_ROOT,
  MAXIMUM_PRIVATE_RECORD_BYTES,
  readPrivate,
  writePrivate,
} from "./instruction-capture-private-file.js";

/**
 * Texts given to sessions in a terminal (ADR-0700). Nothing proves who wrote one: a program's notice,
 * a nested AI's prompt, and a teammate's words arrive the same way. None is read for a rule; only
 * their number is kept, and the owner states a rule with `lervo knowledge instruction intake`.
 */
const FILE = "terminal-texts.json";
export const TERMINAL_TEXTS_PATH = `${INSTRUCTION_CAPTURE_ROOT}/${FILE}`;
/** How long the number is shown after the last one. */
const SHOWN_MILLISECONDS = 24 * 3_600_000;

export interface UnreadTerminalTexts {
  readonly count: number;
  readonly since: string;
  readonly lastAt: string;
}

function valid(value: unknown): value is UnreadTerminalTexts {
  const texts = value as Partial<UnreadTerminalTexts> | null;
  return (
    typeof texts === "object" &&
    texts !== null &&
    Number.isSafeInteger(texts.count) &&
    texts.count! > 0 &&
    typeof texts.since === "string" &&
    typeof texts.lastAt === "string" &&
    Number.isFinite(Date.parse(texts.lastAt))
  );
}

/** The number still shown, or null. A damaged file is moved aside whole first. */
export async function readUnreadTerminalTexts(
  repositoryRoot: string,
  now: Date,
): Promise<UnreadTerminalTexts | null> {
  const texts = (await readPrivate(
    repositoryRoot,
    INSTRUCTION_CAPTURE_ROOT,
    FILE,
    MAXIMUM_PRIVATE_RECORD_BYTES,
    valid,
  )) as UnreadTerminalTexts | null;
  if (texts === null) return null;
  return now.getTime() - Date.parse(texts.lastAt) < SHOWN_MILLISECONDS ? texts : null;
}

/** Counts one more. Two at the same moment may count as one: the number is only for the list. */
export async function countUnreadTerminalText(repositoryRoot: string, now: Date): Promise<void> {
  const before = await readUnreadTerminalTexts(repositoryRoot, now);
  const at = now.toISOString();
  await writePrivate(repositoryRoot, INSTRUCTION_CAPTURE_ROOT, FILE, {
    count: (before?.count ?? 0) + 1,
    since: before?.since ?? at,
    lastAt: at,
  });
}
