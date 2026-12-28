/**
 * What two separate judgments of one lesson agree on (ADR-1087). One judgment that finds a lesson
 * out of date only raises the doubt; what is done is what the second, asked on its own, also found.
 */
import type {
  AgentMemoryGroundShown,
  AgentMemoryGroundVerdict,
} from "./agent-memory-ground-contract.js";

/** A verdict that finds something out of date, as the first judgment left it. */
export type AgentMemoryGroundDoubt = Extract<AgentMemoryGroundVerdict, { shown: unknown }>;
export type AgentMemoryGroundWhole = Extract<
  AgentMemoryGroundDoubt,
  { verdict: "changed" | "over" }
>;
type Part = Extract<AgentMemoryGroundDoubt, { verdict: "partly" }>;

export type AgentMemoryGroundOutcome =
  | { act: "ask_again"; doubted: AgentMemoryGroundDoubt }
  | { act: "rest"; found: AgentMemoryGroundWhole }
  | { act: "mark"; words: string; shown: AgentMemoryGroundShown }
  | { act: "keep" };

/** Whether both name words of `text` that lie over each other. */
function overlap(text: string, left: string, right: string): boolean {
  const plain = text.replace(/\s+/gu, " ");
  const [from, other] = [plain.indexOf(left), plain.indexOf(right)];
  if (from < 0 || other < 0) return false;
  return from < other + right.length && other < from + left.length;
}

const isPart = (verdict: AgentMemoryGroundDoubt): verdict is Part => verdict.verdict === "partly";

/** `first` is null when no judgment on this ground raised a doubt yet. */
export function agentMemoryGroundOutcome(
  text: string,
  first: AgentMemoryGroundDoubt | null,
  verdict: AgentMemoryGroundVerdict,
): AgentMemoryGroundOutcome {
  if (!("shown" in verdict)) return { act: "keep" };
  if (first === null) return { act: "ask_again", doubted: verdict };
  if (!isPart(first) && !isPart(verdict)) return { act: "rest", found: verdict };
  const mark = ({ words, shown }: Part) => ({ act: "mark" as const, words, shown });
  if (isPart(first) && isPart(verdict)) {
    if (!overlap(text, first.words, verdict.words)) return { act: "keep" };
    // The fewer words are what both found.
    return mark(first.words.length < verdict.words.length ? first : verdict);
  }
  const [part, whole] = isPart(first)
    ? [first, verdict as AgentMemoryGroundWhole]
    : [verdict as Part, first];
  // Work that ended says nothing about whether a word of the lesson is still so.
  return whole.verdict === "changed" ? mark(part) : { act: "keep" };
}
