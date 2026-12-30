import { KNOWLEDGE_BACKGROUND_TEXT } from "./knowledge-background-text.js";
import {
  residentLogConditionsText,
  type ResidentLogConditions,
} from "./resident-log-conditions.js";
import { stampedTextLine, type ResidentLogStamp } from "./resident-log-stamp.js";
import type { SlowProjection } from "./slow-projection-watch.js";

/** Stable classifier of the line; nothing failed, so it is no failure line's code. */
export const SLOW_REFRESH_CODE = "health_refresh_slow";

const minutes = (milliseconds: number) => Math.round(milliseconds / 60_000);

/** The resident log's line for a refresh that has held the projection process long (ADR-1110). */
export function slowProjectionLine(
  slow: SlowProjection,
  stamp: ResidentLogStamp,
  conditions: ResidentLogConditions,
): string {
  const text = KNOWLEDGE_BACKGROUND_TEXT.refreshSlow({
    root: slow.root.replace(/[\r\n\0]+/gu, " "),
    code: SLOW_REFRESH_CODE,
    heldMinutes: minutes(slow.heldMilliseconds),
    waiting: slow.waiting,
    askedMinutes: minutes(slow.askedMilliseconds),
  });
  return stampedTextLine(stamp, `${text} ${residentLogConditionsText(conditions)}\n`);
}
