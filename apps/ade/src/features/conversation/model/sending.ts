// What the owner wrote while the agent was being stopped: it shows at once, and the session's own
// copy takes its place.
import type { ConversationItem, ImageMark } from "@lervo/session-host-contract";

import { useConversationStore } from "./store";
import type { ConversationWindow } from "./window";

/** How far before the send the session's copy may be stamped, by the core's clock. */
const SKEW_MS = 1_000;

let made = 0;

/** Shows the message until the answer says that it was sent, or did not. Answers how to end that. */
export function showSending(text: string, images: readonly ImageMark[], now: number): () => void {
  made += 1;
  const item: ConversationItem = {
    kind: "user_message",
    itemId: `sending-${made}`,
    createdAtMs: now,
    state: "complete",
    text,
    ...(images.length === 0 ? {} : { images: [...images] }),
  };
  useConversationStore.setState(({ sending }) => ({ sending: [...sending, item] }));
  return () =>
    useConversationStore.setState(({ sending }) => ({
      sending: sending.filter(({ itemId }) => itemId !== item.itemId),
    }));
}

/** The window with what is being sent at its end, without what the session already shows. */
export function withSending(
  window: ConversationWindow,
  sending: readonly ConversationItem[],
): ConversationWindow {
  if (sending.length === 0 || window.hasLater) return window;
  const copies = new Set<string>();
  const left = sending.filter((sent) => {
    const copy = window.items.find(
      (item) =>
        item.kind === "user_message" &&
        "text" in sent &&
        item.text === sent.text &&
        item.createdAtMs >= sent.createdAtMs - SKEW_MS &&
        !copies.has(item.itemId),
    );
    if (copy !== undefined) copies.add(copy.itemId);
    return copy === undefined;
  });
  return left.length === 0 ? window : { ...window, items: [...window.items, ...left] };
}
