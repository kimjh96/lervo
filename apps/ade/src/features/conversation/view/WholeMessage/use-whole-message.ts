import { useEffect, useState } from "react";

import type { ReadMessage } from "../whole-messages";

/** What opening a message reads: all its words once they are here, or that reading them failed. */
export interface WholeMessageRead {
  readonly words: string | null;
  readonly failed: boolean;
  readonly retry: () => void;
}

/**
 * Reads the whole message while its line is open. The view that draws the disclosure holds this, so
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
  useEffect(() => {
    if (!opened || read === undefined || message === undefined) return;
    let current = true;
    read(message).then(
      (text) => current && setWhole(text),
      () => current && setWhole("failed"),
    );
    return () => {
      current = false;
    };
  }, [read, message, opened, tries]);
  const failed = opened && whole === "failed";
  return {
    words: opened && !failed ? whole : null,
    failed,
    retry: () => {
      setWhole(null);
      setTries((count) => count + 1);
    },
  };
}
