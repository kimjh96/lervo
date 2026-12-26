import type { ConversationItem } from "@lervo/session-host-contract";

import { applyAppended, type ConversationWindow } from "./window";

const CODE = "room_rejoin_failed";
const saysSo = (item: ConversationItem | undefined): boolean =>
  item?.kind === "lervo_notice" && item.code === CODE;

/**
 * The lane after its newest page could not be read, with a line that says so where the items it
 * misses would be. Each gap keeps its own line: one line for the lane left the place of the second
 * gap with nothing said (Orin, pli_038b0fa3). A read that fails again for the same gap changes that
 * line's code in place.
 */
export function withFailedRead(
  window: ConversationWindow,
  read: {
    readonly code: string;
    readonly atMs: number;
    /** Whether the lane received its items all along since the read before, so no new gap opened. */
    readonly unbroken: boolean;
  },
): ConversationWindow {
  const { attaching, ...rest } = window;
  const { items } = rest;
  const last = items.at(-1);
  const known = read.unbroken ? items.findLast(saysSo) : saysSo(last) ? last : undefined;
  // Only a lane that showed nothing joins what it hears during the read: that follows the gap.
  const first = attaching === true ? undefined : items[0];
  const line: ConversationItem = {
    kind: "lervo_notice",
    itemId:
      known?.itemId ??
      (first !== undefined || last === undefined
        ? "rejoin-failed"
        : `rejoin-failed-${last.itemId}`),
    createdAtMs: known?.createdAtMs ?? Math.min(read.atMs, first?.createdAtMs ?? read.atMs),
    state: "complete",
    code: CODE,
    parameters: { code: read.code },
  };
  if (known === undefined && first !== undefined) return { ...rest, items: [line, ...items] };
  return applyAppended(rest, [line]);
}
