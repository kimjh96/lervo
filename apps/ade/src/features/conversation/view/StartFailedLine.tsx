import type { ConversationItem } from "@lervo/session-host-contract";
import { FormattedMessage } from "react-intl";

import { useAgentStore } from "../../agents";
import styles from "./renderers.module.css";

type Notice = Extract<ConversationItem, { kind: "lervo_notice" }>;

/** Whether the item is the room line of an agent whose session failed at start. */
export function isStartFailedLine(item: Notice): boolean {
  return item.code === "room_delivery_failed" && item.parameters.stage === "start";
}

/**
 * The words of an agent's start failure: "Haru could not start (error_during_execution)", then
 * the failures in a row, and once Lervo holds the agent's turns, that they wait for the next
 * mention.
 */
export function StartFailedText({
  parameters,
  agent,
}: {
  parameters: Notice["parameters"];
  agent: string;
}) {
  const values = {
    agent,
    code: String(parameters.code ?? ""),
    attempts: Number(parameters.attempts ?? 1),
  };
  if (parameters.held === true)
    return <FormattedMessage id="room.startFailedHeld" values={values} />;
  if (values.attempts > 1) return <FormattedMessage id="room.startFailedAgain" values={values} />;
  return <FormattedMessage id="room.startFailed" values={values} />;
}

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
