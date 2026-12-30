// What the attention report shows when provider hooks could not finish telling an agent something.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/** The code of a delivery no hook finished: the item's kind, and what the hook's answer says. */
export const HOOK_DELIVERY_UNFINISHED = "hook_delivery_unfinished";

/**
 * Deliveries of provider hooks that ran out of time, found their record locked, or could not read
 * or write it in the last day. The hook said so in its answer where the agent had something to
 * know, and the next hook looks again, except for what `untold` counts.
 */
export interface HookDeliveryUnfinishedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: typeof HOOK_DELIVERY_UNFINISHED;
  state: "observed";
  /** Unfinished deliveries in the last day; null when their record cannot be read. */
  count: number | null;
  /** From when they are counted: a day ago, or later where the record starts later. */
  countedFrom: string | null;
  firstAt: string | null;
  since: string | null;
  /** By delivery and cause, such as `send_back: deadline`. */
  causes: Record<string, number>;
  /** Those marked told though no answer carried them, which no later hook tells. */
  untold: number;
}
