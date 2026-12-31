import { useEffect, useState } from "react";

import type { ReadMessage } from "../whole-messages";

/** What an open line shows: all the words once they are here, or that reading them failed. */
export interface WholeMessageRead {
  readonly words: string | null;
  readonly failed: boolean;
  readonly retry: () => void;
}

/**
 * Reads the whole message once its line is on the page, so that a press opens straight to the
 * height of all its words. A press before they are here opens to the beginning, since how high the
 * words stand is not known yet, and the space moves on as they come. A reading that failed before
 * the person asked for the words says nothing, and opening the line reads again. The view that draws the disclosure holds this, so
 * the words come with a render of the disclosure, which moves its space in that same commit. Held
 * inside the details, words that came after the opening stood at their full height for a frame
 * before the space heard of them (pli_0d4ff971).
 */
export function useWholeMessage(
  read: ReadMessage,
  message: string | undefined,
  opened: boolean,
): WholeMessageRead {
  const [whole, setWhole] = useState<string | "failed" | null>(null);
  const [tries, setTries] = useState(0);
  const again = () => {
    setWhole(null);
    setTries((count) => count + 1);
  };
  const [wasOpened, setWasOpened] = useState(opened);
  if (wasOpened !== opened) {
    setWasOpened(opened);
    if (opened && whole === "failed") again();
  }
  useEffect(() => {
    if (read === undefined || message === undefined) return;
    let current = true;
    read(message).then(
      (text) => current && setWhole(text),
      () => current && setWhole("failed"),
    );
    return () => {
      current = false;
    };
  }, [read, message, tries]);
  const failed = opened && whole === "failed";
  return {
    words: opened && !failed ? whole : null,
    failed,
    retry: again,
  };
}
