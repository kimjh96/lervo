// What a tool call's answer says of the deliveries its hook could not finish (rule_71ba2fb3): what
// may be left untold, why, and when Lervo looks again. The agent has nothing to do for it.
import { HOOK_DELIVERY_UNFINISHED } from "@lervo/application-contract";
import { messageText, type MessageId } from "@lervo/message-catalog";

import type { HookDeliveryName, UnfinishedDelivery } from "./hook-delivery.js";

/** What is said of each delivery; null for one that is not the agent's to know. */
const SAID = {
  send_back: "hookDelivery.unfinished.sendBack",
  written_send_back: "hookDelivery.unfinished.writtenSendBack",
  work_change: "hookDelivery.unfinished.workChange",
  repository_hooks: "hookDelivery.unfinished.repositoryHooks",
  // A turn's end looks after its answer is out.
  written_settle: null,
  // Saying it would tell the agent of a trial whose request it did not get (ADR-0974).
  duty_check: null,
} as const satisfies Record<HookDeliveryName, MessageId | null>;

/** One line for each delivery left unfinished, or null when the agent has nothing new to know. */
export function unfinishedDeliveriesText(missed: readonly UnfinishedDelivery[]): string | null {
  const lines = missed.flatMap(({ delivery, cause, kind, repeated }) => {
    const said = SAID[delivery];
    const why = kind === null ? cause : `${cause}, ${kind}`;
    const code = `${HOOK_DELIVERY_UNFINISHED} (${delivery}: ${why})`;
    return said === null || repeated === true ? [] : [messageText(said, { code, cause })];
  });
  return lines.length === 0 ? null : lines.join("\n");
}
