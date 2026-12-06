// A message another agent session sent this one, and one that crossed from another conversation
// (Lervo ADE rooms, "One timeline").
import type { ConversationItem } from "@lervo/session-host-contract";
import type { ReactNode } from "react";
import { FormattedMessage } from "react-intl";

import { useAgentStore } from "../../agents";
import { useWorkspaceStore } from "../../workspaces";
import { useRoomStore } from "../model/room-store";
import { AgentText } from "./agent-text";
import { usePeerSender } from "./peer-senders-context";
import styles from "./renderers.module.css";

type PeerMessageItem = Extract<ConversationItem, { kind: "peer_message" }>;
type Origin = NonNullable<PeerMessageItem["origin"]>;

/**
 * The message, as Markdown like any message's, and its line. The line names the conversation it
 * came from by relation between one agent's own conversations ("From the parent conversation
 * Rebuild plan") and by sender otherwise ("From Bora, in Rebuild plan"); the title opens that
 * conversation. `title` is null for one the list no longer holds, which shows as a closed
 * conversation without a link.
 */
export function CrossedPeerMessageView({
  item,
  origin,
  title,
  onOpen,
}: {
  item: PeerMessageItem;
  origin: Origin;
  title: string | null;
  onOpen: () => void;
}) {
  const values = {
    name: item.from,
    relation: origin.relation ?? "",
    title: title ?? <FormattedMessage id="room.closedConversation" />,
    link: (chunks: ReactNode) =>
      title === null ? (
        chunks
      ) : (
        <button type="button" className={styles.roomLink} onClick={onOpen}>
          {chunks}
        </button>
      ),
  };
  return (
    <div className={styles.peer}>
      {/* motion: Fixed parts */}
      <span className={styles.peerFrom}>
        <FormattedMessage id="conversation.peer.fromConversation" values={values} />
      </span>
      <AgentText text={item.text} className={styles.peerText} />
    </div>
  );
}

/**
 * A peer message with `origin` (ADR-0670). The title comes from the list, so a renamed
 * conversation shows its current one.
 */
function CrossedPeerMessage({ item, origin }: { item: PeerMessageItem; origin: Origin }) {
  const known = useWorkspaceStore((store) =>
    store.workspaces.find((workspace) => workspace.workspaceId === origin.workspaceId),
  );
  const select = useWorkspaceStore((store) => store.select);
  return (
    <CrossedPeerMessageView
      item={item}
      origin={origin}
      title={known === undefined ? null : (known.title ?? known.branch)}
      onOpen={() => select(origin.workspaceId)}
    />
  );
}

/**
 * A message another agent session sent this one: at the start of the line like the agent's words,
 * but framed and named, so it never reads as the person's message or the agent's own. One that
 * crossed from another conversation names that conversation instead (ADR-0670).
 */
export function PeerMessage({ item }: { item: PeerMessageItem }) {
  // A message the timeline gives a sender is that agent's own, under its speaker line, with no
  // card and no "From" (Lervo ADE rooms, "One timeline"); the sender comes from the core's record,
  // never from a name (pli_79b5ffe8).
  const sender = usePeerSender(item.itemId);
  if (sender !== undefined) return <AgentText text={item.text} className={styles.agent} />;
  if (item.origin !== undefined) return <CrossedPeerMessage item={item} origin={item.origin} />;
  return <SessionPeerMessage item={item} />;
}

/** A peer message without an origin, named by its sender. */
function SessionPeerMessage({ item }: { item: PeerMessageItem }) {
  // Work this conversation's lead sent itself from another conversation it leads goes unnamed:
  // the line above names that conversation, and "From Kian" read as Kian writing to Kian (owner,
  // 2026-11-29).
  const lead = useRoomStore((store) => store.leadAgentId);
  const own = useAgentStore(
    (store) => store.agents.find((agent) => agent.agentId === lead)?.displayName === item.from,
  );
  return (
    <div className={styles.peer}>
      {/* motion: Fixed parts */}
      {own ? null : (
        <span className={styles.peerFrom}>
          <FormattedMessage id="conversation.peer.from" values={{ name: item.from }} />
        </span>
      )}
      <AgentText text={item.text} className={styles.peerText} />
    </div>
  );
}
