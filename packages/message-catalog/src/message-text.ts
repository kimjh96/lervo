// The wording Lervo's core and CLI show, in one ICU catalog (ADR-1027). A caller names a message
// and passes its values; plurals, choices, and what a sentence leaves out are in the message.
import { IntlMessageFormat } from "intl-messageformat";

import english from "./messages.en.json" with { type: "json" };

export type MessageId = keyof typeof english;

/** A number is shown as its plain digits; a list or a unit is made into text by its owner. */
export type MessageValues = Readonly<Record<string, string | number>>;

/** English is the only catalog, as in the ADE (ade-convention.md, Localization). */
const LOCALE = "en";

const parsed = new Map<MessageId, IntlMessageFormat>();

/** Parses a message at its first use, so a command pays only for the messages it shows. */
function formatOf(id: MessageId): IntlMessageFormat {
  let format = parsed.get(id);
  if (format === undefined) {
    // Text such as `<commit>` is shown as written; no message holds markup.
    format = new IntlMessageFormat(english[id].defaultMessage, LOCALE, undefined, {
      ignoreTag: true,
    });
    parsed.set(id, format);
  }
  return format;
}

/** The text of a message. A value the shown text needs and does not get is an error. */
export function messageText(id: MessageId, values: MessageValues = {}): string {
  return String(formatOf(id).format({ ...values }));
}
