// ADR-1101: a prompt's answer stays within what the provider shows whole. A longer one goes to a
// file and the model sees only its beginning, so the rules for every reply, which end it, were lost.
import { capContextBytes } from "./terminal-context-budget.js";
import { endedWithEveryReplyRules } from "./terminal-every-reply-rules.js";

const SEPARATOR = "\n\n";

/** What the notice calls each section that waits for a later answer when this one has no room. */
export const WAITING_SECTION = {
  oldMessages: "messages held for you before work records",
  outgrownCommands: "why Lervo ended a command of this session",
  proposals: "reviewed proposals for documents (`lervo knowledge proposal list`)",
} as const;

/** Its delivery is recorded before the answer is put together, so it does not come again. */
const MEMORY_NAME =
  "your memory on what this prompt names, which does not come again (`lervo agent memory show`)";

/** A section that may wait: it comes again until `shown` settles it. */
export interface WaitingSection {
  readonly name: (typeof WAITING_SECTION)[keyof typeof WAITING_SECTION];
  readonly text: string;
  shown(): Promise<void>;
}

/** What a prompt's answer always carries, whatever else has room. */
export interface PromptAnswerFrame {
  readonly base: string;
  readonly bootstrapNotice: string | null;
  /** The rules for every reply, which end the answer whole. */
  readonly ending: { readonly text: string } | null;
}

export interface PromptAnswerParts extends PromptAnswerFrame {
  readonly knowledge: string | null;
  readonly memory: string | null;
  /** In the order shown; the last is the first to wait. */
  readonly waiting: readonly WaitingSection[];
}

export interface FittedPromptAnswer {
  readonly text: string;
  /** The waiting sections the text holds, to settle once it was shown. */
  readonly shown: readonly WaitingSection[];
  readonly baseCut: boolean;
}

function noticeOf(names: readonly string[], limit: number): string {
  return `Left out of this answer, because the provider shows an answer whole only up to ${limit} characters: ${names.join("; ")}. Unless said otherwise, each comes with a later answer that has room.`;
}

function textOf(parts: PromptAnswerParts, notice: string | null): string {
  const context = [
    parts.base,
    parts.knowledge,
    parts.memory,
    ...parts.waiting.map(({ text }) => text),
    notice,
  ]
    .filter((text) => text !== null)
    .join(SEPARATOR);
  const noticed = parts.bootstrapNotice === null ? context : `${context}\n${parts.bootstrapNotice}`;
  return endedWithEveryReplyRules(noticed, parts.ending);
}

/** What stands beside a section that is chosen before the answer is put together. */
export interface PromptAnswerBeside {
  readonly baseCharacters: number;
  readonly bootstrapNotice: string | null;
  readonly endingCharacters: number;
  readonly taken: string | null;
}

/**
 * The characters one more recorded section may take, so that the longest notice always fits after
 * it: what is recorded as delivered must be in the answer.
 */
export function promptAnswerRoom(beside: PromptAnswerBeside, limit: number): number {
  const taken = [
    beside.baseCharacters,
    beside.bootstrapNotice?.length ?? 0,
    beside.endingCharacters,
    beside.taken?.length ?? 0,
    noticeOf(Object.values(WAITING_SECTION), limit).length,
  ].filter((characters) => characters > 0);
  const used = taken.reduce((sum, characters) => sum + characters + SEPARATOR.length, 0);
  return Math.max(0, limit - used);
}

/**
 * The answer within `limit` characters, or whole where no limit is known. Whole sections are left
 * out and named, those that come again first, then the memory. The base is cut at its end only when
 * it does not fit beside the ending, which is never cut or left out.
 */
export function fitPromptAnswer(
  parts: PromptAnswerParts,
  limit: number | null,
): FittedPromptAnswer {
  const whole = { text: textOf(parts, null), shown: parts.waiting, baseCut: false };
  if (limit === null || whole.text.length <= limit) return whole;
  const fitted = (memory: string | null, kept: number) => {
    const shown = parts.waiting.slice(0, kept);
    const names = [
      ...(memory === parts.memory ? [] : [MEMORY_NAME]),
      ...parts.waiting.slice(kept).map(({ name }) => name),
    ];
    const notice = names.length === 0 ? null : noticeOf(names, limit);
    return { text: textOf({ ...parts, memory, waiting: shown }, notice), shown, baseCut: false };
  };
  for (let kept = parts.waiting.length - 1; kept >= 0; kept -= 1) {
    const answer = fitted(parts.memory, kept);
    if (answer.text.length <= limit) return answer;
  }
  const least = fitted(null, 0);
  const room = limit - (least.text.length - parts.base.length);
  if (least.text.length <= limit || room <= 0) return least;
  const base = capContextBytes(parts.base, room);
  return { ...least, text: `${base}${least.text.slice(parts.base.length)}`, baseCut: true };
}
