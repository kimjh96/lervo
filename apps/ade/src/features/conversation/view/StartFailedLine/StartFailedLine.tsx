import { useAgentStore } from "../../../agents";
import styles from "../message-lines.module.css";
import { type Notice } from "./start-failed";
import { StartFailedText } from "../StartFailedText/StartFailedText";

/**
 * The room line of an agent whose session failed at start (Lervo ADE rooms, "A session that
 * fails at start"). The session host names the agent by ID, so the line takes its name from the
 * team; an agent the team no longer lists shows its ID.
 */
export function StartFailedLine({ item }: { item: Notice }) {
  const agentId = String(item.parameters.agentId ?? "");
  const name = useAgentStore(
    (store) => store.agents.find((agent) => agent.agentId === agentId)?.displayName,
  );
  return (
    <p className={styles.roomLine}>
      <StartFailedText parameters={item.parameters} agent={name ?? agentId} />
    </p>
  );
}
