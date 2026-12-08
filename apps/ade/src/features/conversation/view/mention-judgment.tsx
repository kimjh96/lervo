// An agent message's @Name mentions as the core judged them (Lervo ADE rooms, "The ADE").
import { type ComponentType, createContext, type ReactNode, useContext } from "react";

import { MentionText, mentionParts, teamAgents, useAgentStore } from "../../agents";
import type { BackedName, BackedWorkReader } from "../model/backed-work";
import { isUnsent, type MentionJudgment } from "../model/mention-judgments";

/** How a name that called nobody reads; the conversation's own view gives it with its words. */
export type UnsentPill = ComponentType<{ name: string; to: string; from: string | null }>;
/** How a backed name that opens its work reads; the conversation's own view gives it too. */
export type BackedPill = ComponentType<{
  name: string;
  backed: BackedName;
  read: BackedWorkReader;
}>;

const Judgment = createContext<{
  judgment: MentionJudgment;
  Unsent: UnsentPill;
  Backed: BackedPill;
} | null>(null);

/**
 * How the conversation reads a backed name's work through the core, or null when the core or the
 * session host does not know `work.read`: a backed name then stays today's pill.
 */
const WorkReader = createContext<BackedWorkReader | null>(null);
export const BackedWorkProvider = WorkReader.Provider;
/** The conversation's reader of backed work, or null when the core cannot read it. */
export const useBackedWorkReader = (): BackedWorkReader | null => useContext(WorkReader);

/**
 * Whether the reader also reads work a person gave or holds, with the person as a null party: only
 * a core that advertises `work.read_people`, through a session host whose contract takes a null
 * party, answers it; an older one answers `work: null`, so a next step a person gave or holds then
 * stays words.
 */
const ReadsPeople = createContext(false);
export const ReadsPeopleProvider = ReadsPeople.Provider;
export const useReadsPeople = (): boolean => useContext(ReadsPeople);

/**
 * Gives the text of one agent message the core's judgment of its mentions, and the pills a name
 * that called nobody and a backed name read as. The markdown that draws the text loads without the conversation's
 * words, so the pill comes from here rather than from an import of its own.
 */
export function MentionJudgmentProvider(props: {
  judgment: MentionJudgment | null;
  Unsent: UnsentPill;
  Backed: BackedPill;
  children: ReactNode;
}) {
  const { judgment, Unsent, Backed } = props;
  return (
    <Judgment.Provider value={judgment === null ? null : { judgment, Unsent, Backed }}>
      {props.children}
    </Judgment.Provider>
  );
}

/**
 * Text with its mentions as pills. In an agent message the core judged, a team agent's name that
 * no work record backs reads as the red pill, which says when opened that the name was not sent
 * and why; a backed name is today's pill that opens the work it went with; the sender's own, and
 * any name the core did not judge stay today's pill.
 * Elsewhere, such as in the owner's turn, every mention is today's pill, since it calls the agent.
 */
export function JudgedMentionText(props: { text: string }) {
  const judged = useContext(Judgment);
  const read = useContext(WorkReader);
  const agents = useAgentStore((store) => store.agents);
  if (judged === null || !judged.judgment.judged) return <MentionText text={props.text} />;
  const { judgment, Unsent, Backed } = judged;
  return mentionParts(props.text, teamAgents(agents)).map((part, index) => {
    if (typeof part === "string") return part;
    if (isUnsent(part.agentId, judgment))
      return <Unsent key={index} name={part.name} to={part.agentId} from={judgment.sender} />;
    const itemId = judgment.backed.get(part.agentId);
    // A backed name opens the work it went with, once the core can read it.
    if (read !== null && itemId !== undefined && judgment.sender !== null)
      return (
        <Backed
          key={index}
          name={part.name}
          read={read}
          backed={{ itemId, from: judgment.sender, to: part.agentId, atMs: judgment.atMs }}
        />
      );
    return <MentionText key={index} text={part.name} />;
  });
}
