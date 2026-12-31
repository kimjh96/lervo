import type { ConversationItem } from "@lervo/session-host-contract";

import { applyAppended, type ConversationWindow, settled } from "./window";

const CODE = "room_rejoin_failed";
const saysSo = (item: ConversationItem | undefined): boolean =>
  item?.kind === "lervo_notice" && item.code === CODE;

/**
 * What a lane holds without a gap: its items before the first line that says some could not be read.
 * The page that is read after all goes on from there, and brings what the gap left out.
 */
export function beforeFailedRead(window: ConversationWindow): ConversationWindow {
  const gap = window.items.findIndex(saysSo);
  if (gap === -1) return window;
  // What the lane is known to hold ends at the gap, whatever the conversation showed after it.
  const { arrivedLater: _past, attaching: _read, heldUntil: _until, ...held } = settled(window);
  const items = held.items.slice(0, gap);
  return { ...held, items, hasLater: false, ...(gap === 0 ? {} : { attaching: true }) };
}

/**
 * The lane after its newest page could not be read, with a line that says so where the items it
 * misses would be. Each gap keeps its own line: one line for the lane left the place of the second
 * gap with nothing said (Orin, pli_038b0fa3). A read that fails again for the same gap changes that
 * line's code in place. A lane that says more exists later says it already, and the later page it
 * goes on with brings what this read would have.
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
  if (rest.hasLater) return rest;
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
