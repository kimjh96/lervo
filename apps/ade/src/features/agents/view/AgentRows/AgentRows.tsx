import { useState } from "react";
import type { AgentSummary } from "@lervo/session-host-contract";
import { useDepartingInPlace } from "@lervo/ui";

import { useAgentStore } from "../../model/store";
import { AgentRow } from "../AgentRow";

/**
 * The team's rows. Each project's list keeps its own departures, so switching projects, which
 * crossfades the whole list, never reads as agents leaving. The rows the list mounts with were
 * there before the person saw it, such as an agent hired since the last launch whose list came
 * before the first screen, so only a later one arrives.
 */
export function AgentRows(props: { team: readonly AgentSummary[] }) {
  const shown = useDepartingInPlace(props.team, agentKey);
  const arrived = useAgentStore((store) => store.arrived);
  const [first] = useState(() => new Set(props.team.map(agentKey)));
  return shown.map(({ item, leaving }) => (
    <AgentRow
      key={item.agentId}
      agent={item}
      arrived={arrived.has(item.agentId) && !first.has(item.agentId)}
      leaving={leaving}
    />
  ));
}

const agentKey = (agent: AgentSummary) => agent.agentId;
