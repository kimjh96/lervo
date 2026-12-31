import type { ConversationItem } from "@lervo/session-host-contract";
import { Presence } from "@lervo/ui";
import { useState } from "react";

import styles from "./SpeakerPlace.module.css";
import { SpeakerLine } from "../SpeakerLine";

/**
 * An item's speaker line. A row already there takes one as another agent's item lands right before
 * it, and the line moves as that item's row does: it opens its space with it, on one clock, or shows
 * at once where that row takes its space at once, above the rows being read (`opens`). A row that mounts with it shows it at once, since the row arrives or
 * was already read, and so do a page of history that adds one and the list of agents that names its
 * speaker: the place starts again with each earlier page and each other list (`history`), so only a
 * change while the conversation runs moves (2026-11-28). The room a change of speaker keeps above
 * the line is the line's own (`.speakerRoom`), so it comes and goes with the line. The layout
 * harness lays out a room with it.
 */
export function SpeakerPlace(props: {
  history: string | undefined;
  /** Whether the speaker changes at this item. */
  speaks: boolean;
  /** Whether a line that comes now opens its space; read as the line comes. */
  opens: boolean;
  /** The agent the timeline names as the item's speaker, if any. */
  agentId: string | undefined;
  item: ConversationItem;
}) {
  const { item, speaks } = props;
  // A line that shows at once starts its place again, as a page of history does.
  const [line, setLine] = useState({ speaks, atOnce: 0 });
  if (line.speaks !== speaks)
    setLine({ speaks, atOnce: line.atOnce + (speaks && !props.opens ? 1 : 0) });
  const peer = item.kind === "peer_message" ? item : undefined;
  // A message from another conversation ends its sender's line with where it came from.
  const origin =
    peer?.origin === undefined ? undefined : { origin: peer.origin, sentAtMs: peer.createdAtMs };
  return (
    <Presence key={`${props.history ?? ""} ${line.atOnce}`} enterOnMount={false}>
      {speaks ? (
        <div className={styles.speakerRoom}>
          <SpeakerLine agentId={props.agentId} reportedName={peer?.from} origin={origin} />
        </div>
      ) : null}
    </Presence>
  );
}
