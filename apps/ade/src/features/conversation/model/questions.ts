// The agents' questions with choices in one timeline, and the owner's answers as the card above
// the reply card gathers them (Lervo ADE sessions, "Questions").
import type { Choices } from "@lervo/session-host-contract";

/** The lead's lane, whose items the room leaves with their own names. */
export const LEAD_LANE = "";

/**
 * The session an item of the timeline came from: a joined agent's, whose items the room names
 * `<sessionId>:<itemId>`, or the lead's, as `LEAD_LANE`.
 */
export function laneOf(itemId: string): string {
  const at = itemId.indexOf(":");
  return at === -1 ? LEAD_LANE : itemId.slice(0, at);
}

/** One question's answer while the owner gathers it: the labels chosen and their own words. */
export interface Pick {
  readonly labels: readonly string[];
  /** Whether the owner's own words count, and what they wrote. */
  readonly other: boolean;
  readonly words: string;
}

/** The answers to one agent's questions while the owner gathers them, and the question shown. */
export interface Draft {
  readonly step: number;
  readonly picks: ReadonlyMap<number, Pick>;
}

export const EMPTY_PICK: Pick = { labels: [], other: false, words: "" };
export const EMPTY_DRAFT: Draft = { step: 0, picks: new Map() };

/**
 * A question's pick after choosing `label`: the one answer, or one more of several where the
 * question allows them. One answer of one leaves the owner's own words.
 */
export function chose(pick: Pick, label: string, multiSelect: boolean): Pick {
  if (!multiSelect) return { ...pick, labels: [label], other: false };
  const labels = pick.labels.includes(label)
    ? pick.labels.filter((chosen) => chosen !== label)
    : [...pick.labels, label];
  return { ...pick, labels };
}

/** A question's pick after choosing its own words, or writing them, which chooses them too. */
export function choseOther(pick: Pick, multiSelect: boolean, words?: string): Pick {
  const other = words === undefined && multiSelect ? !pick.other : true;
  return {
    labels: multiSelect ? pick.labels : [],
    other,
    words: words ?? pick.words,
  };
}

/**
 * A question's answer as the provider reads it: the chosen labels in the order offered, then the
 * owner's own words, joined by ", "; null while it has none.
 */
export function answerOf(question: Choices["questions"][number], pick: Pick): string | null {
  const labels = question.options
    .map((option) => option.label)
    .filter((label) => pick.labels.includes(label));
  const words = pick.other ? pick.words.trim() : "";
  const parts = words === "" ? labels : [...labels, words];
  return parts.length === 0 ? null : parts.join(", ");
}

/** The answers to send, each by its question's text; null while a question has none. */
export function answersOf(choices: Choices, draft: Draft): Record<string, string> | null {
  const answers: Record<string, string> = {};
  for (const [index, question] of choices.questions.entries()) {
    const answer = answerOf(question, draft.picks.get(index) ?? EMPTY_PICK);
    if (answer === null) return null;
    answers[question.question] = answer;
  }
  return answers;
}
