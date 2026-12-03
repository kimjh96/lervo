// An agent message's @Name mentions as the core judged them (Lervo ADE rooms, "The ADE").
import { type ComponentType, createContext, type ReactNode, useContext } from "react";

import { MentionText, mentionParts, teamAgents, useAgentStore } from "../../agents";
import { isUnsent, type MentionJudgment } from "../model/mention-judgments";

/** How a name that called nobody reads; the conversation's own view gives it with its words. */
export type UnsentPill = ComponentType<{ name: string; to: string; from: string | null }>;

const Judgment = createContext<{ judgment: MentionJudgment; Unsent: UnsentPill } | null>(null);

/**
 * Gives the text of one agent message the core's judgment of its mentions, and the pill a name
 * that called nobody reads as. The markdown that draws the text loads without the conversation's
 * words, so the pill comes from here rather than from an import of its own.
 */
export function MentionJudgmentProvider(props: {
  judgment: MentionJudgment | null;
  Unsent: UnsentPill;
  children: ReactNode;
}) {
  const { judgment, Unsent } = props;
  return (
    <Judgment.Provider value={judgment === null ? null : { judgment, Unsent }}>
      {props.children}
    </Judgment.Provider>
  );
}

/**
 * Text with its mentions as pills. In an agent message the core judged, a team agent's name that
 * no work record backs reads as the red pill, which says when opened that the name was not sent
 * and why; a backed name, the sender's own, and any name the core did not judge stay today's pill.
 * Elsewhere, such as in the owner's turn, every mention is today's pill, since it calls the agent.
 */
export function JudgedMentionText(props: { text: string }) {
  const judged = useContext(Judgment);
  const agents = useAgentStore((store) => store.agents);
  if (judged === null || !judged.judgment.judged) return <MentionText text={props.text} />;
  const { judgment, Unsent } = judged;
  return mentionParts(props.text, teamAgents(agents)).map((part, index) => {
    if (typeof part === "string") return part;
    return isUnsent(part.agentId, judgment) ? (
      <Unsent key={index} name={part.name} to={part.agentId} from={judgment.sender} />
    ) : (
      <MentionText key={index} text={part.name} />
    );
  });
}
