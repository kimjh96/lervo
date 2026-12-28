// What `lervo work assign` and `lervo workspace start` say when new work names no message of the
// owner's, one Lervo does not know, or none too early (ADR-0993, ADR-1057).

/** One message a refusal offers. */
export interface OriginChoice {
  readonly message: string;
  /** When the owner said it, and its words; null when its words are not kept. */
  readonly saidAt: string | null;
  readonly words: string | null;
  /** The record that comes from it, or null for a message the owner wrote to the agent. */
  readonly record: string | null;
}

/** What a refusal can offer. */
export interface NearbyMessages {
  readonly choices: readonly OriginChoice[];
  /** Kept messages of the owner's did not all read, so one near the work may be missing. */
  readonly unread: boolean;
}

/** How much of a message's words one line shows, enough to tell the messages apart. */
const SHOWN_CHARACTERS = 200;

/** For a `--from` that names nothing a message can have. */
export const ORIGIN_FORM_TEXT =
  "--from takes the ID of a message of the owner's, or none, alone or with the value a refusal gave it.";

const noneText = (none: string): string =>
  `use --from ${none} when it comes from no message of the owner's, or you cannot tell which`;

const UNREAD = "Lervo could not read all of the owner's kept messages (owner_words_unreadable)";

/** Beside work that was given with none while messages of the owner's may be near it. */
export const ORIGIN_NOT_SHOWN_TEXT = `${UNREAD}, so one that asks for this work may not have been shown. The work names no message.`;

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

export function originNeededText(nearby: NearbyMessages, none: string): string {
  const ask = `Name the owner's message this work comes from with --from <message-id>, the one whose words ask for this work; ${noneText(none)}. Nothing was given.`;
  if (nearby.choices.length > 0) return listed(ask, nearby);
  return nearby.unread
    ? `${ask} ${UNREAD}, so it lists none.`
    : `${ask} No kept message of the owner's is near this work.`;
}

/** For `none` from an agent that was not shown these messages, or not told that some did not read. */
export function originUnseenText(nearby: NearbyMessages, none: string): string {
  if (nearby.choices.length === 0)
    return `${UNREAD}, so it could not check whether one is near this work. Name the one whose words ask for this work with --from <message-id> if you know it; ${noneText(none)}. Nothing was given.`;
  return listed(
    `Messages of the owner's are near this work, and none is taken only after you were shown them. Read them: name the one whose words ask for this work with --from <message-id>; ${noneText(none)}. Nothing was given.`,
    nearby,
  );
}

function listed(ask: string, { choices, unread }: NearbyMessages): string {
  const missing = unread ? [`${UNREAD}, so one may be missing here.`] : [];
  return [`${ask} Messages near this work:`, ...choices.map(lineOf), ...missing].join("\n");
}

export const originNotKeptText = (message: string, none: string): string =>
  `${message} has no record of the owner's, no record near this work names it, and no kept message of the owner's has this number. Check the number, or ${noneText(none)}. Nothing was given.`;

export const originUnreadText = (message: string, none: string): string =>
  `Lervo could not check ${message}: the owner's kept messages did not all read. Run the command again, or ${noneText(none)}. Nothing was given.`;
