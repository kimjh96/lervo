import type { ConversationItem } from "@lervo/session-host-contract";
import { Presence } from "@lervo/ui";

import styles from "./SpeakerPlace.module.css";
import { SpeakerLine } from "../SpeakerLine";

/**
 * An item's speaker line. It comes and goes with its space when agents join, a joined agent's item
 * lands between others, or the list of agents names its speaker only once the row shows, as after a
 * list that failed (pli_943f646f). A row that mounts with it shows it at once, since the row arrives
 * or was already read, and so does a page of history that adds one: the place starts again with each
 * earlier page (`history`), so only a change while the conversation runs moves (2026-11-28). The room a change of speaker keeps above
 * the line is the line's own (`.speakerRoom`), so it comes and goes with the line. The layout
 * harness lays out a room with it.
 */
export function SpeakerPlace(props: {
  history: number;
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
  return (
    <Presence key={props.history} enterOnMount={false}>
      {props.speaks ? (
        <div className={styles.speakerRoom}>
          <SpeakerLine agentId={props.agentId} reportedName={peer?.from} origin={origin} />
        </div>
      ) : null}
    </Presence>
  );
}
