// What `lervo work assign` and `lervo workspace start` say when new work names no message of the
// owner's, one Lervo does not know, or none too early (ADR-0993, ADR-1057, ADR-1141).

/** One message a refusal offers. */
export interface OriginChoice {
  readonly message: string;
  /** When the owner said it, and its words; null when no kept message that read has them. */
  readonly saidAt: string | null;
  readonly words: string | null;
  /** The record that comes from it, or null for a message the owner wrote to the agent. */
  readonly record: string | null;
  /**
   * The step this is the newest message of that record from before, among those that are kept and
   * read, or null when the record names it now. One that is not kept may have come between.
   */
  readonly step: string | null;
}

/** The owner's record a step was made under, whose message at that time Lervo cannot tell. */
export interface UnknownOrigin {
  readonly record: string;
  readonly step: string;
  /** A kept message joined the record after the step; false when none that joined it was read. */
  readonly wroteSince: boolean;
}

/** What a refusal can offer. */
export interface NearbyMessages {
  readonly choices: readonly OriginChoice[];
  readonly unknown: readonly UnknownOrigin[];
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

/** With kept messages that did not read, none may be said to be missing from the kept ones. */
const unknownText = ({ record, step, wroteSince }: UnknownOrigin, unread: boolean): string => {
  const since = wroteSince ? "the owner wrote there again since, and " : "";
  const kept = wroteSince
    ? "no message from before that is kept"
    : "no message the owner wrote there is kept, so when each was written is unknown";
  const why =
    since + (unread ? "the message may be among the kept ones Lervo could not read" : kept);
  return `Lervo cannot tell which message ${record} came from when ${step} was made (owner_words_origin_unknown): ${why}.`;
};

/** Beside work given with none: what may be near it and was not shown, or "" for nothing. */
export const notShownText = ({ unknown, unread }: NearbyMessages): string =>
  [
    ...(unread
      ? [
          `${UNREAD}, so one that asks for this work may not have been shown. The work names no message.`,
        ]
      : []),
    ...unknown.map((origin) => unknownText(origin, unread)),
  ].join("\n");

function lineOf({ message, saidAt, words, record, step }: OriginChoice, unread: boolean): string {
  const characters = [...(words ?? "").replace(/\s+/gu, " ").trim()];
  const shown = characters.slice(0, SHOWN_CHARACTERS).join("");
  const noWords = unread
    ? "its words may be among the kept ones Lervo could not read"
    : "its words are not kept";
  const said =
    words === null ? noWords : `${shown}${characters.length > SHOWN_CHARACTERS ? "…" : ""}`;
  const source =
    step === null
      ? `what ${record} comes from`
      : `of the messages of ${record} from before ${step} was made, the newest Lervo could read`;
  const where = record === null ? "to you" : source;
  return `- ${message} (${saidAt === null ? "" : `${saidAt}, `}${where}): ${said}`;
}

export const originNeededText = (nearby: NearbyMessages, none: string): string =>
  withMessages(
    `Name the owner's message this work comes from with --from <message-id>, the one whose words ask for this work; ${noneText(none)}. Nothing was given.`,
    nearby,
  );

/** For `none` from an agent that was not shown these messages, or not told that some did not read. */
export const originUnseenText = (nearby: NearbyMessages, none: string): string =>
  withMessages(
    nearby.choices.length === 0
      ? `Lervo could not check whether a message of the owner's is near this work. Name the one whose words ask for this work with --from <message-id> if you know it; ${noneText(none)}. Nothing was given.`
      : `Messages of the owner's are near this work, and none is taken only after you were shown them for this work. Read them: name the one whose words ask for this work with --from <message-id>; ${noneText(none)}. Nothing was given.`,
    nearby,
  );

export const originNotKeptText = (message: string, nearby: NearbyMessages, none: string): string =>
  withMessages(
    `${message} has no record of the owner's, no record near this work names it, and no kept message of the owner's has this number. Check the number, or ${noneText(none)}. Nothing was given.`,
    nearby,
  );

/** For a message the owner's record names now, which may be newer than the step that led to it. */
export const originNamedNowText = (
  message: string,
  { record, step }: Pick<UnknownOrigin, "record" | "step">,
  nearby: NearbyMessages,
  none: string,
): string =>
  withMessages(
    `${record} names ${message} now, but no kept message of the owner's has this number, so Lervo cannot tell whether it was written before ${step} was made. Name another message, or ${noneText(none)}. Nothing was given.`,
    nearby,
  );

export const originUnreadText = (message: string, nearby: NearbyMessages, none: string): string =>
  withMessages(
    `Lervo could not check ${message}: the owner's kept messages did not all read. Run the command again, or ${noneText(none)}. Nothing was given.`,
    nearby,
  );

/** What is asked, then every message near the work, and what may be missing among them. */
function withMessages(ask: string, { choices, unknown, unread }: NearbyMessages): string {
  const notes = unknown.map((origin) => unknownText(origin, unread));
  if (choices.length > 0) {
    const missing = unread ? [`${UNREAD}, so one may be missing here.`] : [];
    const lines = choices.map((choice) => lineOf(choice, unread));
    return [`${ask} Messages near this work:`, ...lines, ...notes, ...missing].join("\n");
  }
  const nothing = unread
    ? `${UNREAD}, so it lists none.`
    : "No kept message of the owner's is near this work.";
  return [`${ask} ${nothing}`, ...notes].join("\n");
}
