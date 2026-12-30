import { FormattedMessage, useIntl } from "react-intl";

import type { LinePause } from "../../model/line-content";
import { announcedAgents, type LineAgent } from "../../model/working-line";

/**
 * Who is on the line, such as "Working: Juno, Orin · Needs you, Yuna", or the pause while no one
 * is; read aloud only when who is on it changes, never at each new activity.
 */
export function StatusAnnouncement(props: {
  agents: readonly LineAgent[];
  pause: LinePause | null;
}) {
  const intl = useIntl();
  const entries = announcedAgents(props.agents).map((agent) =>
    agent.state === "needsYou"
      ? intl.formatMessage(
          { id: "conversation.working.agent" },
          {
            name: agent.name ?? "",
            activity: intl.formatMessage({ id: "conversation.working.needsYou" }),
          },
        )
      : (agent.name ?? ""),
  );
  if (entries.length === 0) return props.pause === null ? null : props.pause.full;
  const names = new Intl.ListFormat(intl.locale, { type: "unit", style: "short" }).format(entries);
  return <FormattedMessage id="conversation.working.announce" values={{ names }} />;
}
