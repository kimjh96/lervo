import { useAgentStore } from "../../agents";
import { useQuestions } from "./questions-context";

/** The agent that asked a waiting question, as its tab names it. */
export function useAsker(itemId: string) {
  const askerId = useQuestions().askerOf(itemId);
  return useAgentStore((store) => store.agents.find((agent) => agent.agentId === askerId));
}
