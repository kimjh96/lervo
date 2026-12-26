// ADR-0645: the delivery markers the launcher leaves for each prompt it answered from the cached
// base, and their record as `terminal.context.base_delivered` on the server's next served prompt.
import { randomUUID } from "node:crypto";
import { lstat, readdir, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { replaceFile } from "@lervo/filesystem-durability";
import { baseDeliveryEventSchemaVersion, writerEventSchemaVersion } from "@lervo/event-contract";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  terminalBaseDeliveryReasons,
  type TerminalContextBaseDeliveredEventPayload,
} from "@lervo/schemas";

import { TERMINAL_OBSERVATION_POLICY_VERSION } from "./terminal-event-coordinates.js";

/** The launcher prints no cached base older than this. */
const MAXIMUM_CACHE_AGE_MS = 30 * 60_000;
/** Base-directory files older than this are dropped, markers included. */
export const TERMINAL_BASE_FILE_RETENTION_MS = 24 * 60 * 60_000;
const MAXIMUM_MARKERS = 32;
const MARKER_NAME = /^([a-f0-9]{16})\.(\d{13})\.(\d{1,10})\.unserved$/u;

export type BaseDeliveryStorage = Pick<
  ProjectStorage,
  "writableEventSchemaVersion" | "manifest" | "events" | "close"
>;

interface Marker {
  name: string;
  payload: TerminalContextBaseDeliveredEventPayload | null;
  /** The random identity the server gave the delivery, once it tried to record it. */
  id: string | null;
}

/** A marker the launcher may still be writing, which is left for the next prompt. */
const MARKER_SETTLE_MS = 10_000;

function parseMarker(name: string, content: string, now: number): Marker | null {
  const match = MARKER_NAME.exec(name)!;
  const deliveredAt = Number(match[2]);
  if (content === "" && now - deliveredAt < MARKER_SETTLE_MS) return null;
  const dropped = { name, payload: null, id: null };
  if (now - deliveredAt > TERMINAL_BASE_FILE_RETENTION_MS) return dropped;
  try {
    const value = JSON.parse(content) as { reason?: unknown; age?: unknown; id?: unknown };
    const reason = terminalBaseDeliveryReasons.find((known) => known === value.reason);
    if (
      reason === undefined ||
      !Number.isSafeInteger(value.age) ||
      (value.age as number) < 0 ||
      (value.age as number) > MAXIMUM_CACHE_AGE_MS
    )
      return dropped;
    return {
      name,
      payload: {
        reason,
        cacheAgeMilliseconds: value.age as number,
        deliveredAt: new Date(deliveredAt).toISOString(),
      },
      id: typeof value.id === "string" && /^[a-f0-9]{32}$/u.test(value.id) ? value.id : null,
    };
  } catch {
    return dropped;
  }
}

/** The checkout's delivery markers, oldest first, at most 32. */
export async function baseDeliveryMarkerNames(directory: string, key: string): Promise<string[]> {
  return (await readdir(directory))
    .filter((name) => MARKER_NAME.exec(name)?.[1] === key)
    .sort()
    .slice(0, MAXIMUM_MARKERS);
}

/**
 * Records the checkout's delivery markers at writer schema 14. Each delivery gets a random
 * identity, written into its marker before the record, so a marker that a failed removal or an
 * exit left behind is recognised and never recorded twice, and no identity reveals the checkout.
 * A marker stays until it was recorded or proved unrecordable, so a busy store only delays it.
 */
export async function recordBaseDeliveries(
  directory: string,
  names: readonly string[],
  open: () => Promise<BaseDeliveryStorage>,
  now: number,
): Promise<number> {
  if (names.length === 0) return 0;
  const markers: Marker[] = [];
  for (const name of names) {
    const path = resolve(directory, name);
    const stat = await lstat(path).catch(() => null);
    const content =
      stat?.isFile() === true && stat.size <= 256
        ? await readFile(path, "utf8").catch(() => "")
        : "";
    const marker = parseMarker(name, content, now);
    if (marker !== null) markers.push(marker);
  }
  const recordable = markers.filter((marker) => marker.payload !== null);
  for (const marker of recordable)
    if (marker.id === null) {
      marker.id = randomUUID().replaceAll("-", "");
      await replaceFile(
        resolve(directory, marker.name),
        JSON.stringify({
          reason: marker.payload!.reason,
          age: marker.payload!.cacheAgeMilliseconds,
          id: marker.id,
        }),
      );
    }
  let recorded = 0;
  if (recordable.length > 0) {
    const storage = await open();
    try {
      if (
        writerEventSchemaVersion(storage.writableEventSchemaVersion) >=
        baseDeliveryEventSchemaVersion
      ) {
        storage.events.transact((transaction) => {
          for (const marker of recordable) {
            const id = marker.id!;
            if (storage.events.get(`evt_${id}`) !== null) continue;
            transaction.append({
              eventId: `evt_${id}`,
              projectId: storage.manifest.projectId,
              runId: `run_basedelivery_${id}`,
              sessionId: `ses_basedelivery_${id}`,
              type: "terminal.context.base_delivered",
              occurredAt: marker.payload!.deliveredAt,
              actor: { kind: "system" },
              schemaVersion: baseDeliveryEventSchemaVersion,
              policyVersion: TERMINAL_OBSERVATION_POLICY_VERSION,
              payload: marker.payload!,
            });
            recorded += 1;
          }
        });
      }
    } finally {
      await storage.close();
    }
  }
  // Recorded, or one an older writer cannot record, too old, or malformed: dropped either way.
  await Promise.all(markers.map((marker) => rm(resolve(directory, marker.name), { force: true })));
  return recorded;
}
