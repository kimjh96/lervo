import type { ReactNode } from "react";

import { Presence } from "../../../ui/Presence";

/**
 * A part of the line that comes, goes, or changes while the line stays (ADE motion, "Working
 * status"): it fades with its space, and new words named by `contentKey`, such as an agent's
 * activity, crossfade with the old in place, while the chip and the entries around them stay put.
 * The fading layers hold the highlighted words whole, since WebKit paints no text that an inner
 * fading layer holds under `background-clip: text`. A part laid out only to measure shows at once.
 */
export function LinePresence(props: {
  measuring: boolean;
  contentKey?: string;
  children: ReactNode;
}) {
  if (props.measuring) return props.children;
  // What the line holds when its place mounts, as with a conversation opened while it works,
  // shows at once; what changes later fades (ADE motion, principle 8).
  return (
    <Presence
      as="span"
      {...(props.contentKey === undefined ? {} : { contentKey: props.contentKey })}
      enterOnMount={false}
    >
      {props.children}
    </Presence>
  );
}
