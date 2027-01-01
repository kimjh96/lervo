import type { ConversationItem } from "@lervo/session-host-contract";
import { Presence } from "@lervo/ui";

import { useRoomStore } from "../../model/room-store";
import { useConversationStore } from "../../model/store";
import { AgentText } from "../AgentText";
import { usePacedText } from "../paced";
import styles from "../message-lines.module.css";
import { HeldMessage } from "../HeldMessage";
import { useHeldWord } from "../held-words-context";
import { useNoticeOver } from "../notices-over-context";

export function AgentMessage({
  item,
}: {
  item: Extract<ConversationItem, { kind: "agent_message" }>;
}) {
  // A joined agent's items carry its session in their identifier, so an item finds its arrival
  // time in one of the two stores only.
  const leadArrivedAt = useConversationStore((store) => store.grownAt[item.itemId]);
  const memberArrivedAt = useRoomStore((store) => store.grownAt[item.itemId]);
  const arrivedAt = leadArrivedAt ?? memberArrivedAt;
  const text = usePacedText(item.itemId, item.text, arrivedAt);
  // The reply streams until its item completes and the pacer has shown all of it.
  const live = item.state === "streaming" || text.length < item.text.length;
  // A message a later copy repeats gives its space back (`repeatedMessages`).
  const repeated = useNoticeOver();
  const held = useHeldWord();
  const words = <AgentText text={text} live={live} className={styles.agent} />;
  // A message after an answer a hook held stands behind that answer's line (`heldWords`).
  if (held !== undefined)
    return (
      <HeldMessage first={held.line === item.itemId} line={held.row} count={held.count}>
        {words}
      </HeldMessage>
    );
  return (
    <Presence enterOnMount={false}>
      {/* motion: A message arrives live */}
      {repeated ? null : (
        <div className={styles.said} data-row-room>
          {words}
        </div>
      )}
    </Presence>
  );
}
