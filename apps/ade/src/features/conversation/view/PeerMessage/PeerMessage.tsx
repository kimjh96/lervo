// A message another agent session sent this one (Lervo ADE rooms, "One timeline").
import type { ConversationItem } from "@lervo/session-host-contract";

import { AgentText } from "../AgentText/AgentText";
import styles from "../message-lines.module.css";

type PeerMessageItem = Extract<ConversationItem, { kind: "peer_message" }>;

/**
 * A message from another session, its sender's own: its words as any agent's, under the speaker
 * line the timeline opens for it, which names the sender and ends with where a message from
 * another conversation came from. It has no card and no "From" (owner, 2026-12-06; mockup
 * ade-owner-feedback-0606, items 2 and 3; pli_2d319229).
 */
export function PeerMessage({ item }: { item: PeerMessageItem }) {
  return <AgentText text={item.text} className={styles.agent} />;
}
