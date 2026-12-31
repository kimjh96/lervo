import { MentionText, mentionParts, teamAgents, useAgentStore } from "../../../agents";
import { isUnsent } from "../../model/mention-judgments";
import { useIsLate } from "../late-mentions";
import { useBackedWorkReader, useMentionJudgment } from "../mention-judgment";

/**
 * Text with its mentions as pills. In an agent message the core judged, a team agent's name that
 * no work record backs reads as the red pill, which says when opened that the name was not sent
 * and why; a backed name is today's pill that opens the work it went with; the sender's own, and
 * any name the core did not judge stay today's pill.
 * One found only after the message was painted is `quiet`, a pill that takes no room, until reopened.
 * Elsewhere, such as in the owner's turn, every mention is today's pill, since it calls the agent.
 */
export function JudgedMentionText(props: { text: string }) {
  const judged = useMentionJudgment();
  const read = useBackedWorkReader();
  const isLate = useIsLate();
  const agents = useAgentStore((store) => store.agents);
  if (judged === null || !judged.judgment.judged)
    return <MentionText text={props.text} isLate={isLate} />;
  const { judgment, Unsent, Backed } = judged;
  return mentionParts(props.text, teamAgents(agents)).map((part, index) => {
    if (typeof part === "string") return part;
    const quiet = isLate(part.agentId, part.name);
    if (isUnsent(part.agentId, judgment))
      return (
        <Unsent
          key={index}
          name={part.name}
          to={part.agentId}
          from={judgment.sender}
          quiet={quiet}
        />
      );
    const itemId = judgment.backed.get(part.agentId);
    // A backed name opens the work it went with, once the core can read it.
    if (read !== null && itemId !== undefined && judgment.sender !== null)
      return (
        <Backed
          key={index}
          name={part.name}
          read={read}
          quiet={quiet}
          backed={{ itemId, from: judgment.sender, to: part.agentId, atMs: judgment.atMs }}
        />
      );
    return <MentionText key={index} text={part.name} isLate={isLate} />;
  });
}
