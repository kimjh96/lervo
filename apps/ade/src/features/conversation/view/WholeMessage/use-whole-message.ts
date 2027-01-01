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
 * full height for a frame before the space heard of them (pli_0d4ff971). The words themselves are
 * the conversation's, and the line holds only whether its own reading failed: a line that held them
 * too heard nothing of words that a reading it had let go of brought later (Nari, pli_4ddc5853).
 */
export function useWholeMessage(
  { read, words, keep }: WholeMessageSource,
  message: string | undefined,
  opened: boolean,
): WholeMessageRead {
  const whole = message === undefined ? undefined : words.get(message);
  const isRead = whole !== undefined;
  // `again` is a reading under text that is already unfolded, which stays so until it is done.
  const [missing, setMissing] = useState<"failed" | "again" | null>(null);
  const [tries, setTries] = useState(0);
  const readAgain = (from: "again" | null) => {
    setMissing(from);
    setTries((count) => count + 1);
  };
  const [wasOpened, setWasOpened] = useState(opened);
  if (wasOpened !== opened) {
    setWasOpened(opened);
    if (opened && missing === "failed") readAgain(null);
    // Folded since, the text waits for the words like any other opening.
    if (opened && missing === "again") setMissing(null);
  }
  const readable = read !== undefined && message !== undefined;
  const [wasReadable, setWasReadable] = useState(readable);
  if (wasReadable !== readable) {
    setWasReadable(readable);
    // Opened while nothing could be read, such as before the connection, it shows its beginning.
    if (readable && wasOpened && opened && missing === null) setMissing("again");
  }
  useEffect(() => {
    if (read === undefined || message === undefined || isRead) return;
    let current = true;
    read(message).then(
      (all) => keep(message, all),
      () => current && setMissing("failed"),
    );
    return () => {
      current = false;
    };
  }, [read, keep, message, isRead, tries]);
  return {
    words: opened && isRead ? whole : null,
    failed: opened && !isRead && missing === "failed",
    waits: opened && !isRead && missing === null && readable,
    retry: () => readAgain("again"),
  };
}
