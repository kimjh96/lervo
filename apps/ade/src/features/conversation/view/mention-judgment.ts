// An agent message's @Name mentions as the core judged them (Lervo ADE rooms, "The ADE").
import { type ComponentType, createContext, useContext } from "react";
import type { BackedName, BackedWorkReader } from "../model/backed-work";
import type { MentionJudgment } from "../model/mention-judgments";

/** How a name that called nobody reads; the conversation's own view gives it with its words. */
export type UnsentPill = ComponentType<{
  name: string;
  to: string;
  from: string | null;
  /** Whether it was found only after its message was painted (`late-mentions.ts`). */
  quiet: boolean;
}>;

/** How a backed name that opens its work reads; the conversation's own view gives it too. */
export type BackedPill = ComponentType<{
  name: string;
  backed: BackedName;
  read: BackedWorkReader;
  quiet: boolean;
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
 * Gives the text of one agent message the core's judgment of its mentions, and the pills a name
 * that called nobody and a backed name read as. The markdown that draws the text loads without the
 * conversation's words, so the pills come from here rather than from an import of its own.
 */
export const MentionJudgmentProvider = Judgment.Provider;

/** The core's judgment of the message the text stands in, or null where nothing was judged. */
export const useMentionJudgment = () => useContext(Judgment);
