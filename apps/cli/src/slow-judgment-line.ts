import { messageText } from "@lervo/message-catalog";

import {
  residentLogConditionsText,
  type ResidentLogConditions,
} from "./resident-log-conditions.js";
import { stampedTextLine, type ResidentLogStamp } from "./resident-log-stamp.js";
import type { SlowRequest } from "./slow-request-watch.js";

/** The resident log's line for a judging process that left a pass long without an answer (ADR-1147). */
export function slowJudgmentLine(
  slow: SlowRequest,
  stamp: ResidentLogStamp,
  conditions: ResidentLogConditions,
): string {
  const text = messageText("residentJudgment.slow", {
    repository: slow.root.replace(/[\r\n\0]+/gu, " "),
    minutes: Math.round(slow.askedMilliseconds / 60_000),
    waiting: slow.waiting,
  });
  return stampedTextLine(stamp, `${text} ${residentLogConditionsText(conditions)}\n`);
}
