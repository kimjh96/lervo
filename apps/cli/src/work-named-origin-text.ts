// What `lervo work assign` and `lervo workspace start` say when new work names no message of the
// owner's, or one Lervo does not know (ADR-0992).

/** One message a refusal offers. */
export interface OriginChoice {
  readonly message: string;
  /** When the owner said it, and its words; null when its words are not kept. */
  readonly saidAt: string | null;
  readonly words: string | null;
  /** The record that comes from it, or null for a message the owner wrote to the agent. */
  readonly record: string | null;
}

/** How much of a message's words one line shows, enough to tell the messages apart. */
const SHOWN_CHARACTERS = 200;

/** For a `--from` that names nothing a message can have. */
export const ORIGIN_FORM_TEXT = "--from takes the ID of a message of the owner's, or none.";

const NONE =
  "use --from none when it comes from no message of the owner's, or you cannot tell which";

function lineOf({ message, saidAt, words, record }: OriginChoice): string {
  const characters = [...(words ?? "").replace(/\s+/gu, " ").trim()];
  const shown = characters.slice(0, SHOWN_CHARACTERS).join("");
  const said =
    words === null
      ? "its words are not kept"
      : `${shown}${characters.length > SHOWN_CHARACTERS ? "…" : ""}`;
  const where = record === null ? "to you" : `what ${record} comes from`;
  return `- ${message} (${saidAt === null ? "" : `${saidAt}, `}${where}): ${said}`;
}

export function originNeededText(choices: readonly OriginChoice[] | null): string {
  const ask = `Name the owner's message this work comes from with --from <message-id>, the one whose words ask for this work; ${NONE}. Nothing was given.`;
  if (choices === null)
    return `${ask} Lervo could not read the owner's kept messages (owner_words_unreadable), so it lists none.`;
  if (choices.length === 0) return `${ask} No kept message of the owner's is near this work.`;
  return [`${ask} Messages near this work:`, ...choices.map(lineOf)].join("\n");
}

export const originNotKeptText = (message: string): string =>
  `${message} has no record of the owner's, no record near this work names it, and no kept message of the owner's has this number. Check the number, or ${NONE}. Nothing was given.`;

export const originUnreadText = (message: string): string =>
  `Lervo could not check ${message}: the owner's kept messages did not all read. Run the command again, or ${NONE}. Nothing was given.`;
