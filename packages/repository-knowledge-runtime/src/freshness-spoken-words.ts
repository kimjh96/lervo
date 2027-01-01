// How a document and a source are compared by their words, whatever way each writes a name.

/** `text` as its words in lower case, with a space around each: "readHistory.ts" is " read history ts ". */
export const spokenWords = (text: string): string =>
  ` ${text
    .replace(/([\p{Ll}\d])(\p{Lu})/gu, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "")
    .join(" ")} `;
