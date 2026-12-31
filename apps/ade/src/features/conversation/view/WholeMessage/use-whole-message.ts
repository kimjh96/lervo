import { useEffect, useState } from "react";

import type { WholeMessageSource } from "../WholeMessages";

/** What an open line shows: all the words once they are here, or that reading them failed. */
export interface WholeMessageRead {
  readonly words: string | null;
  readonly failed: boolean;
  /** The line is open and its words are still on their way, so its text stays folded until then. */
  readonly waits: boolean;
  readonly retry: () => void;
}

/**
 * Reads the whole message once its line is on the page, so that a press opens straight to the
 * height of all its words. A press before they are here turns the caret, and the text unfolds once
 * they come or could not be read, so the space moves once. A reading that failed before the person
 * asked for the words says nothing, and opening the line reads again. The view that draws the
 * disclosure holds this, so the words come with a render of the disclosure, which moves its space
 * in that same commit. Held inside the details, words that came after the opening stood at their
 * full height for a frame before the space heard of them (pli_0d4ff971). Words the conversation
 * has already are there from the first render, and are not read again.
 */
export function useWholeMessage(
  { read, known, keep }: WholeMessageSource,
  message: string | undefined,
  opened: boolean,
): WholeMessageRead {
  // `again` is a reading under text that is already unfolded, which stays so until it is done.
  const [whole, setWhole] = useState<{ words: string } | "failed" | "again" | null>(() => {
    const words = message === undefined ? undefined : known(message);
    return words === undefined ? null : { words };
  });
  const [tries, setTries] = useState(0);
  const readAgain = (from: "again" | null) => {
    setWhole(from);
    setTries((count) => count + 1);
  };
  const [wasOpened, setWasOpened] = useState(opened);
  if (wasOpened !== opened) {
    setWasOpened(opened);
    if (opened && whole === "failed") readAgain(null);
    // Folded since, the text waits for the words like any other opening.
    if (opened && whole === "again") setWhole(null);
  }
  const readable = read !== undefined && message !== undefined;
  const [wasReadable, setWasReadable] = useState(readable);
  if (wasReadable !== readable) {
    setWasReadable(readable);
    // Opened while nothing could be read, such as before the connection, it shows its beginning.
    if (readable && wasOpened && opened && whole === null) setWhole("again");
  }
  useEffect(() => {
    if (read === undefined || message === undefined || known(message) !== undefined) return;
    let current = true;
    read(message).then(
      (words) => {
        keep(message, words);
        if (current) setWhole({ words });
      },
      () => current && setWhole("failed"),
    );
    return () => {
      current = false;
    };
  }, [read, known, keep, message, tries]);
  return {
    words: opened && whole !== null && typeof whole === "object" ? whole.words : null,
    failed: opened && whole === "failed",
    waits: opened && whole === null && readable,
    retry: () => readAgain("again"),
  };
}
