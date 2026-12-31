// The event a change of the agent registry still owes (ADR-1189). The registry is a file and
// its events lie in a database, so no single write covers both: a process that dies between them
// would leave a changed registry whose event nobody misses. This note says what is owed first.
import { rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";

import type { WorkforceEvent, WorkforceEventRecorder } from "./types.js";
import { digest, fail } from "./workforce-state-validation.js";
import { atomicWrite, readBounded } from "./workforce-state-io.js";

const OWED_EVENT_FILE = "agents.owed-event.json";
const NOTE_SCHEMA_VERSION = 1;
const NOTE_KIND = "lervo_owed_agent_event";
const MESSAGES = {
  unknown: (event: WorkforceEvent | null) =>
    `An earlier change to the agents ended midway, and Lervo cannot tell whether it was made${event === null ? "" : `: ${event.type} at ${event.occurredAt}`}. No event records it. This change was not made; run it again.`,
  unrecorded: (event: WorkforceEvent) =>
    `The ${event.type} event of an earlier change that ended midway could not be recorded, so nothing was changed. It stays in ${OWED_EVENT_FILE} beside the agents until a change can record it.`,
} as const;
const EVENT_IDENTITY = /^[a-f0-9]{32}$/u;

type OwedEvent = WorkforceEvent & { identity: string };

interface OwedEventNote {
  schemaVersion: typeof NOTE_SCHEMA_VERSION;
  kind: typeof NOTE_KIND;
  event: OwedEvent;
  /** The digest of the registry before the change, null for no file, and after it. */
  before: string | null;
  after: string;
  /** Whether a later change found the registry changed and had no recorder to record this. */
  applied: boolean;
}

const notePath = (registryPath: string) => resolve(dirname(registryPath), OWED_EVENT_FILE);
const digestOf = (source: string | null) => (source === null ? null : digest(source));
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function isNote(value: unknown): value is OwedEventNote {
  return (
    isRecord(value) &&
    value.schemaVersion === NOTE_SCHEMA_VERSION &&
    value.kind === NOTE_KIND &&
    (value.before === null || typeof value.before === "string") &&
    typeof value.after === "string" &&
    typeof value.applied === "boolean" &&
    isRecord(value.event) &&
    typeof value.event.type === "string" &&
    typeof value.event.occurredAt === "string" &&
    typeof value.event.identity === "string" &&
    EVENT_IDENTITY.test(value.event.identity) &&
    isRecord(value.event.payload)
  );
}

/** The note in `source`, or null when it does not read as one. */
function parsedNote(source: string): OwedEventNote | null {
  try {
    const value: unknown = JSON.parse(source);
    return isNote(value) ? value : null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

const writeNote = (path: string, note: OwedEventNote) =>
  atomicWrite(path, `${JSON.stringify(note, null, 2)}\n`);

/**
 * Says what a change from `before` to `after` owes, before the registry changes. Only the holder of
 * the registry's lock calls it, after `settleOwedAgentEvent`. Answers the event with the identity it
 * is recorded under, so recording it again adds nothing.
 */
export async function oweAgentEvent(
  registryPath: string,
  change: { before: string | null; after: string; event: WorkforceEvent },
): Promise<OwedEvent> {
  const event = { ...change.event, identity: randomUUID().replaceAll("-", "") };
  await writeNote(notePath(registryPath), {
    schemaVersion: NOTE_SCHEMA_VERSION,
    kind: NOTE_KIND,
    event,
    before: digestOf(change.before),
    after: digest(change.after),
    applied: false,
  });
  return event;
}

export async function clearOwedAgentEvent(registryPath: string): Promise<void> {
  await rm(notePath(registryPath), { force: true });
}

/**
 * Settles what an earlier change that ended midway left owed, before the registry changes again.
 * `source` is the registry now, read under its lock. A change that never reached the registry owes
 * nothing. One that did has its event recorded; without a recorder it stays owed. When another
 * Lervo version changed the registry meanwhile, whether the change was made cannot be told: the
 * note goes, and this change is refused once with a code that says so.
 */
export async function settleOwedAgentEvent(
  registryPath: string,
  source: string | null,
  recordEvent: WorkforceEventRecorder | undefined,
): Promise<void> {
  const path = notePath(registryPath);
  const found = await readBounded(path);
  if (found === null) return;
  const note = parsedNote(found);
  const now = digestOf(source);
  if (note?.before === now) return clearOwedAgentEvent(registryPath);
  if (note === null || !(note.applied || note.after === now)) {
    await clearOwedAgentEvent(registryPath);
    fail("agent_event_unknown", MESSAGES.unknown(note === null ? null : note.event));
  }
  if (recordEvent === undefined) {
    if (!note.applied) await writeNote(path, { ...note, applied: true });
    return;
  }
  try {
    await recordEvent(note.event);
  } catch (error) {
    fail("workforce_write_failed", MESSAGES.unrecorded(note.event), error);
  }
  await clearOwedAgentEvent(registryPath);
}
