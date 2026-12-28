/**
 * What two separate judgments of one lesson agree on (ADR-1087). One judgment that finds a lesson
 * out of date, or a mark on it wrong, only raises the doubt; what is done is what the second, asked
 * on its own, also found.
 */
import type {
  AgentMemoryGroundJudgment,
  AgentMemoryGroundShown,
  AgentMemoryGroundVerdict,
} from "./agent-memory-ground-contract.js";

/** A verdict that finds something out of date. */
type Found = Extract<AgentMemoryGroundVerdict, { shown: unknown }>;
export type AgentMemoryGroundWhole = Extract<Found, { verdict: "changed" | "over" }>;
type Part = Extract<Found, { verdict: "partly" }>;

export type AgentMemoryGroundOutcome =
  | { act: "ask_again"; doubted: AgentMemoryGroundJudgment }
  | { act: "rest"; found: AgentMemoryGroundWhole }
  /** `mark` is new on the lesson, or null; the marks on the words of `unmark` come off. */
  | {
      act: "keep";
      mark: { words: string; shown: AgentMemoryGroundShown } | null;
      unmark: string[];
    };

const isFound = (verdict: AgentMemoryGroundVerdict): verdict is Found => "shown" in verdict;
const isPart = (verdict: Found): verdict is Part => verdict.verdict === "partly";
/** Whether one of them names all the words of the other. */
const covers = (left: string, right: string) => left.includes(right) || right.includes(left);

/** The words both answers find no longer so: the fewer, since the other answer names them too. */
function foundByBoth(first: Found, second: Found): Part | null {
  if (isPart(first) && isPart(second)) {
    if (!covers(first.words, second.words)) return null;
    return first.words.length < second.words.length ? first : second;
  }
  const [part, whole] = isPart(first) ? [first, second] : [second, first];
  // Work that ended says nothing about whether a word of the lesson is still so.
  return isPart(part) && whole.verdict === "changed" ? part : null;
}

/**
 * `first` is null when no judgment on this ground raised a doubt yet, and `marked` holds the words
 * already marked on the lesson.
 */
export function agentMemoryGroundOutcome(
  first: AgentMemoryGroundJudgment | null,
  judged: AgentMemoryGroundJudgment,
  marked: readonly string[],
): AgentMemoryGroundOutcome {
  const known = (words: string) => marked.some((mark) => covers(mark, words));
  if (first === null) {
    const { verdict, soNow } = judged;
    const finds = isFound(verdict) && !(isPart(verdict) && known(verdict.words));
    return finds || soNow.length > 0
      ? { act: "ask_again", doubted: judged }
      : { act: "keep", mark: null, unmark: [] };
  }
  const [one, other] = [first.verdict, judged.verdict];
  const both = isFound(one) && isFound(other);
  if (both && !isPart(one) && !isPart(other)) return { act: "rest", found: other };
  const part = both ? foundByBoth(one, other) : null;
  return {
    act: "keep",
    mark: part === null || known(part.words) ? null : { words: part.words, shown: part.shown },
    unmark: first.soNow.filter((words) => judged.soNow.includes(words)),
  };
}
