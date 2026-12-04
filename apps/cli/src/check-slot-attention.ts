// The host check slots in operating attention (ADR-0717): one informational item while heavy
// checks wait in line, or did in the last hour, with counts and durations only.
import { existsSync } from "node:fs";
import { join } from "node:path";

import type { HeavyCheckQueueAttentionItemV1 } from "@lervo/application-contract";

import { openHostCheckSlots } from "./check-slot-host.js";
import { type CheckSlotSnapshot, defaultCheckSlotDirectory } from "./check-slot-store.js";

/** A wait at least this long in the last hour keeps the item, even when nothing waits now. */
const NOTABLE_WAIT_MS = 5000;

/**
 * The slots' snapshot, or null when this host never used them or they cannot be read. Reading
 * creates nothing on a host whose slots do not exist.
 */
export function readCheckSlotSnapshot(
  now: Date,
  directory: string = defaultCheckSlotDirectory(),
): CheckSlotSnapshot | null {
  if (!existsSync(join(directory, "slots.sqlite"))) return null;
  try {
    const store = openHostCheckSlots(directory);
    try {
      return store.snapshot(now.getTime());
    } finally {
      store.close();
    }
  } catch {
    return null;
  }
}

const seconds = (milliseconds: number) => Math.round(milliseconds / 1000);

/** The item for `snapshot`, or none when nothing waits and the last hour's waits were short. */
export function checkSlotAttentionItems(
  snapshot: CheckSlotSnapshot | null | undefined,
  observedAt: Date,
): HeavyCheckQueueAttentionItemV1[] {
  if (snapshot === null || snapshot === undefined) return [];
  const { lastHour } = snapshot;
  if (snapshot.waiting === 0 && lastHour.gaveUp === 0 && lastHour.longestWaitMs < NOTABLE_WAIT_MS)
    return [];
  return [
    {
      schemaVersion: 1,
      kind: "heavy_check_queue",
      itemId: "heavy_check_queue",
      state: "informational",
      cap: snapshot.cap.cap,
      capSource: snapshot.cap.source,
      holding: snapshot.holding,
      waiting: snapshot.waiting,
      longestCurrentWaitMs: snapshot.longestCurrentWaitMs,
      lastHourWaited: lastHour.waited,
      lastHourLongestWaitMs: lastHour.longestWaitMs,
      lastHourGaveUp: lastHour.gaveUp,
      since: lastHour.since ?? observedAt.toISOString(),
      actionOwner: "host resident",
      requiresUserAction: false,
      blocking: false,
      instruction: `Heavy checks wait in line for this host's ${snapshot.cap.cap} check slots: ${snapshot.holding} holding and ${snapshot.waiting} waiting now; in the last hour ${lastHour.waited} waited, the longest ${seconds(lastHour.longestWaitMs)}s, and ${lastHour.gaveUp} gave up without running. Nothing is needed; \`lervo host check-slots cap <n>\` changes the cap.`,
    },
  ];
}

/** ADR-0717: the slots order heavy checks themselves; the cap is the owner's to change. */
export function checkSlotStep(item: HeavyCheckQueueAttentionItemV1) {
  return {
    actor: "host check slots",
    waitingSince: item.since,
    recommendation:
      "None: heavy checks wait in line; `lervo host check-slots cap <n>` changes the cap",
    inspectCommand: "lervo host check-slots status",
  };
}
