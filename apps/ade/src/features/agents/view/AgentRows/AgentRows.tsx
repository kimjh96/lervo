import type { AgentSummary } from "@lervo/session-host-contract";
import { useDepartingInPlace } from "@lervo/ui";

import { AgentRow } from "../AgentRow/AgentRow";

/**
 * The team's rows. Each project's list keeps its own departures, so switching projects, which
 * crossfades the whole list, never reads as agents leaving.
 */
export function AgentRows(props: { team: readonly AgentSummary[] }) {
  const shown = useDepartingInPlace(props.team, agentKey);
  return shown.map(({ item, leaving }) => (
    <AgentRow key={item.agentId} agent={item} leaving={leaving} />
  ));
}

const agentKey = (agent: AgentSummary) => agent.agentId;
