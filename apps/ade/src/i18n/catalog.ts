import type { MessageFormatElement } from "react-intl";

import en from "./generated/en.json";

/** English is the only shipped catalog; other locales fall back to it (ADE convention). */
export const defaultLocale = "en";

type Messages = Record<string, MessageFormatElement[]>;

const english: Messages = { ...(en as Messages) };
const catalogs: Readonly<Record<string, Messages>> = { en: english };

/**
 * Adds the messages of a surface that loads after the start screen, such as the sentences for
 * Lervo commands, which load with the conversation. The catalog a provider already holds gains
 * them, since it is the same object.
 */
export function addMessages(messages: Messages): void {
  Object.assign(english, messages);
}

/** The OS locale when a catalog exists for it, otherwise English. */
export function chooseLocale(preferred: readonly string[]): string {
  for (const locale of preferred) {
    const language = locale.split("-")[0];
    if (language !== undefined && language in catalogs) return language;
  }
  return defaultLocale;
}

export function messagesFor(locale: string): Messages {
  return catalogs[locale] ?? english;
}
