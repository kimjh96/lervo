// The agent a peer message came from (Lervo ADE rooms, "One timeline").
import { useCallback } from "react";

import { useAgentStore } from "../../agents";
import type { SenderOf } from "../model/room";

/**
 * Finds the team agent a peer message names as its sender, by the name its session reported, so
 * the message shows as that agent's own, under its speaker line. A name the team does not hold,
 * such as another tool's session, finds none, and the message names its sender itself.
 */
export function useSenderOf(): SenderOf {
  const agents = useAgentStore((store) => store.agents);
  return useCallback(
    (name: string) => agents.find((agent) => agent.displayName === name)?.agentId,
    [agents],
  );
}
