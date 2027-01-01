// ADR-1101: a prompt's answer stays within what the provider shows whole. A longer one goes to a
// file and the model sees only its beginning, so the rules for every reply, which end it, were lost.
import { endedWithEveryReplyRules } from "./terminal-every-reply-rules.js";

const SEPARATOR = "\n\n";

/** What the notice calls each section that waits for a later answer when this one has no room. */
export const WAITING_SECTION = {
  stoppedServices: "a Lervo service that is off on this computer",
  newInstructions: "instructions written since you last read them",
  oldMessages: "messages held for you before work records",
  outgrownCommands: "why Lervo ended a command of this session",
  proposals: "reviewed proposals for documents (`lervo knowledge proposal list`)",
} as const;

const CUT =
  "\n[Lervo context cut here for room; read it with `lervo workstream current --context`.]";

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
  return `Left out of this answer, because the provider shows an answer whole only up to ${limit} characters: ${names.join("; ")}. Each comes with a later answer that has room.`;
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

/** The beginning of `text` within `characters`, with a mark where it ends. */
function cutTo(text: string, characters: number): string {
  if (characters < CUT.length) return "";
  // A pair of surrogates is one character and is not split.
  const kept = text.slice(0, characters - CUT.length).replace(/[\uD800-\uDBFF]$/u, "");
  return `${kept}${CUT}`;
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
 * The answer within `limit` characters, or whole where no limit is known. The rules and the memory it
 * carries were chosen for the room `promptAnswerRoom` gave them. Waiting sections are left out whole
 * and named; the base is cut at its end only when it does not fit beside the ending. When the ending
 * leaves no room for that, the names go, then the bootstrap notice, then the base. The ending is
 * never cut or left out.
 */
export function fitPromptAnswer(
  parts: PromptAnswerParts,
  limit: number | null,
): FittedPromptAnswer {
  const whole = { text: textOf(parts, null), shown: parts.waiting, baseCut: false };
  if (limit === null || whole.text.length <= limit) return whole;
  const names = parts.waiting.map(({ name }) => name);
  for (let kept = names.length - 1; kept >= 0; kept -= 1) {
    const shown = parts.waiting.slice(0, kept);
    const notice = noticeOf(names.slice(kept), limit);
    const text = textOf({ ...parts, waiting: shown }, notice);
    if (text.length <= limit) return { text, shown, baseCut: false };
  }
  const { bootstrapNotice } = parts;
  const frames = [
    ...(names.length === 0 ? [] : [{ bootstrapNotice, notice: noticeOf(names, limit) }]),
    { bootstrapNotice, notice: null },
  ];
  const bare = { bootstrapNotice: null, notice: null };
  const framed = (base: string, frame: (typeof frames)[number]) =>
    textOf({ ...parts, ...frame, base, waiting: [] }, frame.notice);
  // Any base brings its separator with it, so the room is counted beside one of a single character.
  const roomIn = (frame: (typeof frames)[number]) => limit - framed(".", frame).length + 1;
  const frame = frames.find((each) => roomIn(each) >= CUT.length) ?? bare;
  const text = framed(cutTo(parts.base, roomIn(frame)), frame);
  return { text, shown: [], baseCut: true };
}
