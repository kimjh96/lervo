// ADR-0852 decision 7: a knowledge stop that ended unshown becomes one attention item naming its
// window, and is then marked reported. The health prefetch finds the windows off the prompt path
// and records them in a host-local file; an owner-facing attention read shows each once.
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { KnowledgeStopUnshownAttentionItemV1 } from "@lervo/application-contract";
import { replaceFile } from "@lervo/filesystem-durability";

import { recordedConvergenceStops, type HealthEventHistory } from "./repository-health-events.js";
import { LONGEST_STOP_WINDOW_MS, stopReporting } from "./repository-health-longest-stop.js";

export const UNSHOWN_STOPS_PATH = ".lervo/state/knowledge/unshown-stops.json";
/** Windows one file keeps; the oldest go first, and every kept one ended in the last seven days. */
const MAXIMUM_WINDOWS = 32;

export interface UnshownStopWindow {
  since: string;
  until: string;
}

interface RecordedWindow extends UnshownStopWindow {
  /** When an owner-facing read first showed it, or null while it waits to be shown. */
  reportedAt: string | null;
}

interface UnshownStopsFile {
  schemaVersion: 1;
  windows: RecordedWindow[];
}

/**
 * The ended stop windows of the last seven days that no prepared turn during them reported.
 * Stops of different obligations that overlap form one window, since a stop line names knowledge
 * as stopped and so speaks for every stop open then. A window whose showing the stream cannot
 * tell, or any window over an incomplete history, is left out: it is unknown, not unshown.
 */
export function unshownEndedStops(history: HealthEventHistory, now: Date): UnshownStopWindow[] {
  if (!history.complete) return [];
  const windows: { since: number; until: number | null }[] = [];
  const stops = recordedConvergenceStops(history, now)
    .map((stop) => ({
      since: Date.parse(stop.since),
      until: stop.until === null ? null : Date.parse(stop.until),
    }))
    .sort((left, right) => left.since - right.since);
  for (const stop of stops) {
    const last = windows.at(-1);
    if (last !== undefined && (last.until === null || stop.since <= last.until)) {
      last.until =
        last.until === null || stop.until === null ? null : Math.max(last.until, stop.until);
    } else windows.push({ ...stop });
  }
  return windows.flatMap(({ since, until }) => {
    if (until === null || until < now.getTime() - LONGEST_STOP_WINDOW_MS) return [];
    const window = { since: new Date(since).toISOString(), until: new Date(until).toISOString() };
    const reporting = stopReporting(
      history,
      { ...window, state: "stopped", reason: null },
      until,
      now,
    );
    return reporting !== null && reporting.reportedAt === null ? [window] : [];
  });
}

async function readWindows(root: string): Promise<RecordedWindow[]> {
  let text: string;
  try {
    text = await readFile(join(root, UNSHOWN_STOPS_PATH), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const parsed = JSON.parse(text) as Partial<UnshownStopsFile>;
  if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.windows))
    throw new Error(`${UNSHOWN_STOPS_PATH} is not schema 1.`);
  return parsed.windows;
}

async function writeWindows(root: string, windows: RecordedWindow[]): Promise<void> {
  const path = join(root, UNSHOWN_STOPS_PATH);
  await mkdir(dirname(path), { recursive: true });
  const file: UnshownStopsFile = { schemaVersion: 1, windows };
  await replaceFile(path, `${JSON.stringify(file, null, 2)}\n`);
}

/**
 * Adds the windows found now to the file, keeping each recorded one's report time, and drops
 * windows that ended more than seven days ago. A window already recorded keeps its entry, so one
 * that was shown is never raised again by a later prefetch. A file that does not read is replaced
 * from the events: a window shown before may then show once more, never not at all.
 */
export async function recordUnshownStops(
  root: string,
  found: readonly UnshownStopWindow[],
  now: Date,
): Promise<void> {
  const recorded = await readWindows(root).catch((error: unknown) => {
    if (error instanceof SyntaxError || (error as Error).message.endsWith("is not schema 1."))
      return [];
    throw error;
  });
  const known = new Set(recorded.map((window) => window.since));
  const windows = [
    ...recorded,
    ...found
      .filter((window) => !known.has(window.since))
      .map((window) => ({ ...window, reportedAt: null })),
  ]
    .filter((window) => Date.parse(window.until) >= now.getTime() - LONGEST_STOP_WINDOW_MS)
    .sort((left, right) => left.since.localeCompare(right.since))
    .slice(-MAXIMUM_WINDOWS);
  if (JSON.stringify(windows) !== JSON.stringify(recorded)) await writeWindows(root, windows);
}

/**
 * The windows that wait to be shown, as attention items. An owner-facing read (`report`) marks
 * them reported, so the next read shows none; the background projection reads without marking.
 */
export async function readUnshownStopAttention(
  root: string,
  now: Date,
  report: boolean,
): Promise<KnowledgeStopUnshownAttentionItemV1[]> {
  const recorded = await readWindows(root);
  const waiting = recorded.filter((window) => window.reportedAt === null);
  if (report && waiting.length > 0)
    await writeWindows(
      root,
      recorded.map((window) =>
        window.reportedAt === null ? { ...window, reportedAt: now.toISOString() } : window,
      ),
    );
  return waiting.map(unshownStopItem);
}

function unshownStopItem(window: UnshownStopWindow): KnowledgeStopUnshownAttentionItemV1 {
  return {
    schemaVersion: 1,
    kind: "knowledge_stop_unshown",
    itemId: `knowledge_stop_unshown:${window.since}`,
    state: "informational",
    since: window.since,
    until: window.until,
    durationMilliseconds: Date.parse(window.until) - Date.parse(window.since),
    actionOwner: "user",
    requiresUserAction: false,
    blocking: false,
    instruction:
      `Knowledge upkeep was stopped from ${window.since} to ${window.until}, and no turn was ` +
      "told while it lasted. It has resumed; this is shown once.",
  };
}

/** Lervo found the window after it ended; nothing waits on anyone. */
export function knowledgeStopUnshownStep(item: KnowledgeStopUnshownAttentionItemV1) {
  return {
    actor: "knowledge resident",
    waitingSince: item.until,
    recommendation: "Read the stop's window; Lervo resumed upkeep on its own",
  };
}
