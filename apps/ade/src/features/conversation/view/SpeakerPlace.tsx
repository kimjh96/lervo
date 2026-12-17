import type { ConversationItem } from "@lervo/session-host-contract";
import { useState } from "react";
import { Presence } from "@lervo/ui";

import { type SpeakerSeen, speakerSeen } from "../model/speaker-starts";
import styles from "./Conversation.module.css";
import { SpeakerLine } from "./SpeakerLine";

/**
 * An item's speaker line. It comes and goes with its space when agents join or a joined agent's
 * item lands between others. A row that mounts with it shows it at once, since the row arrives or
 * was already read, and so does a page of history that adds or removes one: the place starts again
 * when its line changes with an earlier page (`history`), so only a change while the conversation
 * runs moves (2026-11-28). A page that leaves a row's line as it was leaves the place as it was:
 * starting every row's place again with each page drew every speaker line in view anew as the page
 * landed, which showed as a flicker (pli_a6c47ffe). The room a change of speaker keeps above the
 * line is the line's own (`.speakerRoom`), so it comes and goes with the line. The layout harness
 * lays out a room with it.
 */
export function SpeakerPlace(props: {
  history: string | undefined;
  /** Whether the speaker changes at this item. */
  speaks: boolean;
  /** The agent the timeline names as the item's speaker, if any. */
  agentId: string | undefined;
  item: ConversationItem;
}) {
  const { item } = props;
  const peer = item.kind === "peer_message" ? item : undefined;
  // A message from another conversation ends its sender's line with where it came from.
  const origin =
    peer?.origin === undefined ? undefined : { origin: peer.origin, sentAtMs: peer.createdAtMs };
  const start = usePageStart(props.history, props.speaks);
  return (
    <Presence key={start} enterOnMount={false}>
      {props.speaks ? (
        <div className={styles.speakerRoom}>
          <SpeakerLine agentId={props.agentId} reportedName={peer?.from} origin={origin} />
        </div>
      ) : null}
    </Presence>
  );
}

/** How many times an earlier page started the place again, found in the render the page lands in. */
function usePageStart(history: string | undefined, speaks: boolean): number {
  const [seen, setSeen] = useState<SpeakerSeen>({ history, speaks, starts: 0 });
  const next = speakerSeen(seen, history, speaks);
  if (next !== seen) setSeen(next);
  return next.starts;
}
