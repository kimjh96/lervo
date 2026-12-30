import {
  HOOK_DELIVERY_UNFINISHED,
  type HookDeliveryUnfinishedAttentionItemV1,
} from "@lervo/application-contract";
import { messageText } from "@lervo/message-catalog";

import {
  HOOK_DELIVERY_MISSES,
  readHookDeliveryMisses,
  type HookDeliveryMisses,
} from "./hook-delivery-misses.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/** What the misses' file says: its misses, null for none ever, or that it cannot be read. */
export type HookDeliveryMissesRead =
  { readonly status: "read"; readonly kept: HookDeliveryMisses | null } | { status: "unreadable" };

export async function readHookDeliveryAttention(root: string): Promise<HookDeliveryMissesRead> {
  return readHookDeliveryMisses(root).then(
    (kept) => ({ status: "read", kept }) as const,
    () => ({ status: "unreadable" }) as const,
  );
}

const item = (
  found: Pick<
    HookDeliveryUnfinishedAttentionItemV1,
    "count" | "countedFrom" | "firstAt" | "since" | "causes" | "untold" | "instruction"
  >,
): HookDeliveryUnfinishedAttentionItemV1 => ({
  schemaVersion: 1,
  kind: HOOK_DELIVERY_UNFINISHED,
  itemId: HOOK_DELIVERY_UNFINISHED,
  state: "observed",
  actionOwner: "agent",
  requiresUserAction: false,
  blocking: false,
  ...found,
});

/** One item while the last day holds a delivery no hook finished, or the record cannot be read. */
export function hookDeliveryUnfinishedAttentionItems(
  read: HookDeliveryMissesRead | null | undefined,
  now: Date,
): HookDeliveryUnfinishedAttentionItemV1[] {
  if (read === null || read === undefined) return [];
  if (read.status === "unreadable")
    return [
      item({
        count: null,
        countedFrom: null,
        firstAt: null,
        since: null,
        causes: {},
        untold: 0,
        instruction: messageText("attention.hookDelivery.unreadable", {
          path: HOOK_DELIVERY_MISSES,
        }),
      }),
    ];
  if (read.kept === null) return [];
  const from = now.getTime() - DAY_MS;
  const misses = read.kept.misses.filter(({ at }) => Date.parse(at) >= from);
  if (misses.length === 0) return [];
  const causes: Record<string, number> = {};
  for (const { delivery, cause } of misses) {
    const name = `${delivery}: ${cause}`;
    causes[name] = (causes[name] ?? 0) + 1;
  }
  const untold = misses.filter(({ cause }) => cause === "not_taken_back").length;
  const countedFrom = new Date(Math.max(from, Date.parse(read.kept.countedFrom))).toISOString();
  return [
    item({
      count: misses.length,
      countedFrom,
      firstAt: misses[0]!.at,
      since: misses.at(-1)!.at,
      causes,
      untold,
      instruction: messageText("attention.hookDelivery.instruction", {
        count: misses.length,
        countedFrom,
        causes: causesText(causes),
        untold,
      }),
    }),
  ];
}

const causesText = (causes: Readonly<Record<string, number>>): string =>
  Object.entries(causes)
    .map(([cause, count]) => `${cause} ${count}`)
    .join(", ");

/** The item in one row of the report. */
export const hookDeliverySummary = ({
  count,
  countedFrom,
  causes,
}: HookDeliveryUnfinishedAttentionItemV1): string =>
  count === null || countedFrom === null
    ? messageText("attention.hookDelivery.summaryUnknown")
    : messageText("attention.hookDelivery.summary", {
        count,
        countedFrom,
        causes: causesText(causes),
      });

/** Who acts on the item, and how: the next hook, unless no hook tells some of it any more. */
export const hookDeliveryStep = ({ since, untold }: HookDeliveryUnfinishedAttentionItemV1) => ({
  actor: messageText("attention.hookDelivery.actor"),
  waitingSince: since,
  recommendation: messageText("attention.hookDelivery.next", { untold }),
});
