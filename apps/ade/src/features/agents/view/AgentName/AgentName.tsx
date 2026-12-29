import type { AgentSummary } from "@lervo/session-host-contract";
import { useIntl } from "react-intl";
import { EditableName, Text } from "@lervo/ui";

import styles from "./AgentName.module.css";

/**
 * The agent's name, renamed in place (ADE craft rules, 12), as a conversation's title is: pressing
 * it turns it into a field with the same type; Return or leaving the field renames, and Escape
 * keeps the name.
 */
export function AgentName(props: {
  agent: AgentSummary;
  onRename: ((name: string) => void) | undefined;
}) {
  const intl = useIntl();
  const { agent, onRename } = props;
  return (
    <Text
      as="h1"
      type="title"
      tone="primary"
      className={onRename === undefined ? `${styles.heading} ${styles.still}` : styles.heading}
    >
      {onRename === undefined ? (
        agent.displayName
      ) : (
        <EditableName
          name={agent.displayName}
          label={intl.formatMessage({ id: "agents.profile.rename" })}
          action={intl.formatMessage({ id: "agents.profile.rename" })}
          maxLength={40}
          onRename={onRename}
        />
      )}
    </Text>
  );
}
