import type { ConversationItem } from "@lervo/session-host-contract";
import type { ReactNode } from "react";
import { FormattedMessage, FormattedTime } from "react-intl";
import { TextButton } from "@lervo/ui";

import styles from "../message-lines.module.css";
import { useWorkspaceStore } from "../../../workspaces";
import { startedMessages } from "../started-messages";

/** The lines that carry the other conversation's title; the rest name it from the list. */
const TITLED = new Set(["conversation_started", "work_held"]);

export function StartedLine({
  item,
}: {
  item: Extract<ConversationItem, { kind: "lervo_notice" }>;
}) {
  const workspaceId = String(item.parameters.workspace ?? "");
  const known = useWorkspaceStore((store) =>
    store.workspaces.find((workspace) => workspace.workspaceId === workspaceId),
  );
  const select = useWorkspaceStore((store) => store.select);
  const title = TITLED.has(item.code)
    ? String(item.parameters.title ?? "")
    : (known?.title ?? known?.branch ?? null);
  const agent = String(item.parameters.agent ?? "");
  // Held work names when it goes out at the earliest (ADR-0698).
  const { notBefore } = item.parameters;
  const held = {
    reason: String(item.parameters.reason ?? ""),
    time:
      typeof notBefore === "number" ? (
        <FormattedTime value={notBefore} hour="numeric" minute="2-digit" />
      ) : (
        ""
      ),
  };
  if (title === null && item.code !== "conversation_started_by")
    return (
      <p className={styles.roomLine}>
        <FormattedMessage
          {...startedMessages[item.code]}
          values={{
            agent,
            ...held,
            title: <FormattedMessage id="room.closedConversation" />,
            link: (chunks: ReactNode) => chunks,
          }}
        />
      </p>
    );
  if (title === null)
    return (
      <p className={styles.roomLine}>
        <FormattedMessage id="room.conversationStartedByElsewhere" values={{ agent }} />
      </p>
    );
  const link = (chunks: ReactNode) => (
    <TextButton tone="link" disabled={known === undefined} onClick={() => select(workspaceId)}>
      {chunks}
    </TextButton>
  );
  return (
    <p className={styles.roomLine}>
      <FormattedMessage {...startedMessages[item.code]} values={{ agent, title, link, ...held }} />
    </p>
  );
}
