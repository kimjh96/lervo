// How a call is told to a turn that runs (ADR-0700, pli_c4d9db32). A tool call's answer has little
// room, and the owner's words a call carries (ADR-0882) can fill it alone: a call told only whole
// then stayed silent until the turn ended. So a call has shorter forms, and each says what it leaves
// out and the command that reads the whole.

/** What begins each part of a call. */
export const CALL_MARK = "[Lervo room]";

/** Where a call's text holds the owner's words of one message, and the records they stand behind. */
export interface OwnerWordsAt {
  /** The message, by the item ID a record names it with. */
  readonly origin: string;
  readonly records: readonly string[];
  /** The first character of the words in the text, and the one after their last. */
  readonly from: number;
  readonly to: number;
}

/** A call's text, with what a shorter form of it needs. */
export interface CallText {
  readonly text: string;
  readonly ownerWords: readonly OwnerWordsAt[];
  /** Who calls, the record, and each result, without the words any of them wrote. */
  readonly brief: string;
}

/** A call as one answer can tell it. */
export interface CallForm {
  readonly text: string;
  /** The messages whose owner's words the text shows. */
  readonly ownerWordsShown: readonly string[];
  /** Whether the text is the whole call, so that nothing is left to read. */
  readonly whole: boolean;
  /**
   * Whether the text holds all that was written for the agent, and every result with what holds it.
   * A form that does not is only a notice: the call is told once the agent read the whole.
   */
  readonly tells: boolean;
}

/** The owner's message as an agent names it. */
export const messageOf = (origin: string): string => origin.replace(/^pli_/u, "msg_");

/** How an agent reads the whole of a call its running turn was told in a shorter form. */
export const readWholeCall = (itemId: string): string => `\`lervo work list ${itemId}\``;

/** The text without the owner's words `omit` accepts; a line in their place says why. */
function withoutOwnerWords(
  { itemId, text, ownerWords = [] }: CallToTell,
  omit: (origin: string) => string | null,
): CallForm {
  const parts: string[] = [];
  const shown: string[] = [];
  let end = 0;
  for (const { origin, records, from, to } of ownerWords) {
    const why = omit(origin);
    if (why === null) {
      shown.push(origin);
      continue;
    }
    parts.push(
      text.slice(end, from),
      `${CALL_MARK} The owner's words behind ${records.join(", ")} (${messageOf(origin)}) are left out here: ${why}. Read them with ${readWholeCall(itemId)}.`,
    );
    end = to;
  }
  return {
    text: [...parts, text.slice(end)].join(""),
    ownerWordsShown: shown,
    whole: end === 0,
    tells: true,
  };
}

/** A call offered to a running turn; one an older core offered has only its text. */
interface CallToTell extends Pick<CallText, "text">, Partial<Omit<CallText, "text">> {
  readonly itemId: string;
}

/**
 * The forms of a call, the fullest first: whole but for the owner's words this turn was shown
 * already, then without any of the owner's words, then in brief.
 */
export function callForms(call: CallToTell, shown: ReadonlySet<string>): readonly CallForm[] {
  const already = (origin: string) =>
    shown.has(origin) ? "this turn was shown them before" : null;
  const fullest = withoutOwnerWords(call, already);
  return [
    fullest,
    ...(fullest.ownerWordsShown.length === 0
      ? []
      : [
          withoutOwnerWords(
            call,
            (origin) => already(origin) ?? "they do not fit beside this tool call",
          ),
        ]),
    ...(call.brief === undefined
      ? []
      : [{ text: call.brief, ownerWordsShown: [], whole: false, tells: false }]),
  ];
}
