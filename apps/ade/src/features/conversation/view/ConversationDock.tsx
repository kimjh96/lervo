import { FloatingButton, Presence } from "@lervo/ui";
import type { ReactNode, Ref } from "react";
import { FormattedMessage } from "react-intl";

import type { ConversationWindow } from "../model/window";
import styles from "./Conversation.module.css";
import { LatestFailureCard } from "./LatestFailureCard";

/**
 * What floats over the conversation's end on glass: "Jump to latest" with the failure of the last
 * read of the newest page while the reader is away from the live end, then the conversation's own
 * dock, such as the reply card.
 */
export function ConversationDock({
  ref,
  ...props
}: {
  ref: Ref<HTMLDivElement>;
  live: boolean;
  window: ConversationWindow;
  onJump: () => void;
  children: ReactNode;
}) {
  return (
    <div ref={ref} className={styles.dock} data-live={props.live ? "true" : undefined}>
      <Presence arrival="rise" className={styles.jump}>
        {props.live ? null : (
          <div className={styles.jumpStack}>
            <LatestFailureCard window={props.window} />
            <FloatingButton onClick={props.onJump}>
              <FormattedMessage id="conversation.jumpToLatest" />
            </FloatingButton>
          </div>
        )}
      </Presence>
      {props.children}
    </div>
  );
}
