import { type ReactNode, type Ref, useMemo } from "react";
import { FormattedMessage } from "react-intl";
import { FloatingButton, Presence } from "@lervo/ui";

import styles from "../Conversation/Conversation.module.css";
import { LatestFailureCard } from "../LatestFailureCard/LatestFailureCard";

/**
 * What floats over the conversation's end: the newest failure, "Jump to latest" away from the live
 * end, and what the view docks there, such as the reply card.
 */
export function ConversationDock(props: {
  ref: Ref<HTMLDivElement>;
  /** Whether the view stands at the live end. */
  live: boolean;
  onJump: () => void;
  /** Hears of "Jump to latest" as the page draws it and as it goes. */
  jumpRef: Ref<HTMLButtonElement>;
  dock: (live: boolean) => ReactNode;
}) {
  // Drawn again as the view leaves or reaches the live end, never for a step of a scroll.
  const { ref, dock, live, onJump, jumpRef } = props;
  const docked = useMemo(() => dock(live), [dock, live]);
  return (
    <div ref={ref} className={styles.dock} data-live={live ? "true" : undefined}>
      {/* Each glass is its own `Presence`'s child: one inside a wrapper that rose would fade by
          its opacity, and WebKit draws no blur on it then (ADE motion, principle 13). */}
      <div className={styles.jump}>
        <LatestFailureCard live={live} />
        <Presence arrival="rise">
          {live ? null : (
            <FloatingButton ref={jumpRef} onClick={onJump}>
              <FormattedMessage id="conversation.jumpToLatest" />
            </FloatingButton>
          )}
        </Presence>
      </div>
      {docked}
    </div>
  );
}
