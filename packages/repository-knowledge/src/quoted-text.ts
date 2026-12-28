// Whether a text a provider quotes really stands in what it was given, whatever the white space.

/** The text with every run of white space as one space. */
export const collapsedText = (text: string): string => text.replace(/\s+/gu, " ").trim();

/** Whether one of the texts holds the quote, itself already collapsed. */
export const textsHold = (
  texts: ReadonlyArray<string | null | undefined>,
  quote: string,
): boolean => texts.some((text) => typeof text === "string" && collapsedText(text).includes(quote));
