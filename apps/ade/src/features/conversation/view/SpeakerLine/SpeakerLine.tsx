import { useAgentStore } from "../../../agents";
import { type Origin, SpeakerLineView } from "../SpeakerLineView/SpeakerLineView";

/**
 * The line before an agent's turn when the speaking agent changes (Lervo ADE rooms, "The ADE"):
 * its mark, name, and role, and, for a message from elsewhere, its one origin marker at the
 * line's end (ADE design patterns, "Messages from elsewhere"). A conversation with one agent shows
 * it only once another agent speaks.
 */
export function SpeakerLine(props: {
  agentId: string | undefined;
  reportedName?: string | undefined;
  origin?: Origin | undefined;
}) {
  const agent = useAgentStore((store) =>
    store.agents.find((candidate) => candidate.agentId === props.agentId),
  );
  return <SpeakerLineView agent={agent} reportedName={props.reportedName} origin={props.origin} />;
}
