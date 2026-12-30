import {
  HOOK_DELIVERY_UNFINISHED,
  type HookDeliveryUnfinishedAttentionItemV1,
} from "@lervo/application-contract";
import { messageText } from "@lervo/message-catalog";

import {
  HOOK_DELIVERY_MISSES,
  countedSince,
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
  let all = 0;
  let untold = 0;
  for (const { delivery, cause, count } of misses) {
    const name = `${delivery}: ${cause}`;
    causes[name] = (causes[name] ?? 0) + count;
    all += count;
    if (cause === "not_taken_back") untold += count;
  }
  const countedFrom = countedSince(from, { countedFrom: read.kept.countedFrom, misses });
  return [
    item({
      count: all,
      countedFrom,
      firstAt: misses.reduce(
        (first, each) => (each.firstAt < first ? each.firstAt : first),
        misses[0]!.firstAt,
      ),
      since: misses.at(-1)!.at,
      causes,
      untold,
      instruction: messageText("attention.hookDelivery.instruction", {
        count: all,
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
