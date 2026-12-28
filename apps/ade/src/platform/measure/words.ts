// The interface's words as a scene looks for them. They come from the message catalog, which
// `main.tsx` loads with the scenes, so a reworded message moves its scene along with the interface.

import { createIntl } from "react-intl";

import { defaultLocale, messagesFor } from "../../i18n/catalog";

const intl = createIntl({ locale: defaultLocale, messages: messagesFor(defaultLocale) });

/**
 * The message `id` as the interface shows it. A value the scene does not know beforehand, such as a
 * failure's code, is left empty, which gives the words beside it.
 */
export function words(id: string, values?: Record<string, string>): string {
  if (!(id in intl.messages)) throw new Error(`measure_words_unknown: ${id}`);
  return intl.formatMessage({ id }, values);
}
