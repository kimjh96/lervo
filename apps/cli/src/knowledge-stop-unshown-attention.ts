// ADR-0852 decision 7: a knowledge stop that ended unshown becomes one attention item naming its
// window, and is then marked reported. The health prefetch finds the windows off the prompt path
// and records them in a host-local file; an owner-facing attention read shows each once.
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type {
  KnowledgeStopUnshownAttentionItemV1,
  KnowledgeStopUnshownUnreadableAttentionItemV1,
} from "@lervo/application-contract";
import { replaceFile } from "@lervo/filesystem-durability";
import { inOneOrder } from "@lervo/name-order-contract";
import { isSqliteLockContention } from "@lervo/sqlite-connection";

import { withPrivateFileLock } from "./private-file-lock.js";

import { recordedConvergenceStops, type HealthEventHistory } from "./repository-health-events.js";
import { LONGEST_STOP_WINDOW_MS, stopReporting } from "./repository-health-longest-stop.js";
import { KNOWLEDGE_RESIDENT_ACTOR } from "./knowledge-resident-actor.js";

export const UNSHOWN_STOPS_PATH = ".lervo/state/knowledge/unshown-stops.json";
/** Windows one file keeps; the oldest go first, and every kept one ended in the last seven days. */
const MAXIMUM_WINDOWS = 32;
/** A prefetch and an owner read each hold the record's lock for one small read and write. */
const RECORD_LOCK_WAIT_MS = 5_000;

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
  if (!history.stagesComplete) return [];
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

/** The record does not read: it cannot be opened (`file`) or is not a schema 1 record (`shape`). */
class UnshownStopsUnreadableError extends Error {
  constructor(
    readonly reason: "file" | "shape",
    options?: ErrorOptions,
  ) {
    super(`${UNSHOWN_STOPS_PATH} does not read (${reason}).`, options);
    this.name = "UnshownStopsUnreadableError";
  }
}

async function readWindows(root: string): Promise<RecordedWindow[]> {
  let text: string;
  try {
    text = await readFile(join(root, UNSHOWN_STOPS_PATH), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new UnshownStopsUnreadableError("file", { cause: error });
  }
  let parsed: Partial<UnshownStopsFile>;
  try {
    parsed = JSON.parse(text) as Partial<UnshownStopsFile>;
  } catch (error) {
    throw new UnshownStopsUnreadableError("file", { cause: error });
  }
  if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.windows))
    throw new UnshownStopsUnreadableError("shape");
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
 * that was shown is never raised again by a later prefetch. A file that does not read, for any
 * reason, is replaced from the events: a window shown before may then show once more, never not at
 * all. The read and the write hold the record's lock, so an owner read that marks windows shown
 * between them is never undone. A write that fails throws for the prefetch to return to its
 * caller; a lock another process holds past the wait leaves the windows in the events for the next
 * prefetch.
 */
export async function recordUnshownStops(
  root: string,
  found: readonly UnshownStopWindow[],
  now: Date,
): Promise<void> {
  const path = join(root, UNSHOWN_STOPS_PATH);
  await mkdir(dirname(path), { recursive: true });
  await withPrivateFileLock(
    path,
    async () => {
      const recorded = await readWindows(root).catch((error: unknown) => {
        if (error instanceof UnshownStopsUnreadableError) return null;
        throw error;
      });
      const known = new Set((recorded ?? []).map((window) => window.since));
      const windows = [
        ...(recorded ?? []),
        ...found
          .filter((window) => !known.has(window.since))
          .map((window) => ({ ...window, reportedAt: null })),
      ]
        .filter((window) => Date.parse(window.until) >= now.getTime() - LONGEST_STOP_WINDOW_MS)
        .sort((left, right) => inOneOrder(left.since, right.since))
        .slice(-MAXIMUM_WINDOWS);
      if (recorded === null || JSON.stringify(windows) !== JSON.stringify(recorded))
        await writeWindows(root, windows);
    },
    { waitMs: RECORD_LOCK_WAIT_MS },
  ).catch((error: unknown) => {
    if (!isSqliteLockContention(error)) throw error;
  });
}

type UnshownStopAttention = (
  KnowledgeStopUnshownAttentionItemV1 | KnowledgeStopUnshownUnreadableAttentionItemV1
)[];

/**
 * Makes a report from the windows that wait to be shown, as attention items. An owner-facing
 * report (`markShown`) marks them shown under the record's lock, and only once `makeReport` has
 * returned: a report that fails leaves them for the next one, and two reports never show one window
 * twice. The background projection reads without marking or locking. A record that does not read,
 * or whose lock does not open or another process holds past the wait, shows as one unreadable
 * item: the windows are then unknown, never none. Windows whose mark does not write still show, and
 * may show again.
 */
export async function reportUnshownStops<Report>(
  root: string,
  now: Date,
  markShown: boolean,
  makeReport: (items: UnshownStopAttention) => Report,
): Promise<Report> {
  const recorded = markShown
    ? await underRecordLock(root, async (windows) => {
        // The report's own failure leaves the lock as a value, so it never reads as the record's.
        const made = attempt(() => makeReport(windows.filter(waiting).map(unshownStopItem)));
        if (made.ok && windows.some(waiting))
          await writeWindows(
            root,
            windows.map((window) =>
              waiting(window) ? { ...window, reportedAt: now.toISOString() } : window,
            ),
          ).catch(() => undefined);
        return made;
      })
    : await readWindows(root).then(
        (windows) => attempt(() => makeReport(windows.filter(waiting).map(unshownStopItem))),
        unreadableRecord,
      );
  if ("unreadable" in recorded) return makeReport([recorded.unreadable]);
  if (!recorded.ok) throw recorded.error;
  return recorded.report;
}

type Made<Report> = { ok: true; report: Report } | { ok: false; error: unknown };

function attempt<Report>(make: () => Report): Made<Report> {
  try {
    return { ok: true, report: make() };
  } catch (error) {
    return { ok: false, error };
  }
}

async function underRecordLock<Result>(
  root: string,
  use: (windows: RecordedWindow[]) => Promise<Result>,
): Promise<Result | { unreadable: KnowledgeStopUnshownUnreadableAttentionItemV1 }> {
  return withPrivateFileLock(
    join(root, UNSHOWN_STOPS_PATH),
    async () => use(await readWindows(root)),
    { waitMs: RECORD_LOCK_WAIT_MS },
  ).catch(unreadableRecord);
}

function unreadableRecord(error: unknown): {
  unreadable: KnowledgeStopUnshownUnreadableAttentionItemV1;
} {
  if (error instanceof UnshownStopsUnreadableError)
    return { unreadable: unreadableItem(error.reason) };
  // Any other failure is the lock file's own, such as a directory the user cannot write.
  return { unreadable: unreadableItem(isSqliteLockContention(error) ? "lock" : "file") };
}

function waiting(window: RecordedWindow): boolean {
  return window.reportedAt === null;
}

function unreadableItem(
  reason: KnowledgeStopUnshownUnreadableAttentionItemV1["reason"],
): KnowledgeStopUnshownUnreadableAttentionItemV1 {
  return {
    schemaVersion: 1,
    kind: "knowledge_stop_unshown_unreadable",
    itemId: "knowledge_stop_unshown_unreadable",
    state: "observed",
    path: UNSHOWN_STOPS_PATH,
    reason,
    actionOwner: "agent",
    requiresUserAction: false,
    blocking: false,
    instruction:
      "Lervo could not read its record of knowledge stops that ended unshown, so whether one " +
      "waits to be shown is unknown. Each health prefetch tries to replace the record from the " +
      `events; if this stays, it could not, so check that ${UNSHOWN_STOPS_PATH} is a file Lervo ` +
      "can write.",
  };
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
export function knowledgeStopUnshownStep(
  item: KnowledgeStopUnshownAttentionItemV1 | KnowledgeStopUnshownUnreadableAttentionItemV1,
) {
  if (item.kind === "knowledge_stop_unshown_unreadable")
    return {
      actor: KNOWLEDGE_RESIDENT_ACTOR,
      waitingSince: null,
      recommendation: `If this stays after the next health prefetch, check that ${UNSHOWN_STOPS_PATH} is a file Lervo can write`,
    };
  return {
    actor: KNOWLEDGE_RESIDENT_ACTOR,
    waitingSince: item.until,
    recommendation: "Read the stop's window; Lervo resumed upkeep on its own",
  };
}
