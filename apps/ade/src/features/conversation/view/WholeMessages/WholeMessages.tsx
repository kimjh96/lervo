import { createContext, type PropsWithChildren, useContext, useMemo, useState } from "react";

/** Reads the whole of a message of the owner's by its number; none where it cannot be read. */
export type ReadMessage = ((messageId: string) => Promise<string>) | undefined;

/** The whole messages of one conversation: those read so far, and how to read another. */
export interface WholeMessageSource {
  readonly read: ReadMessage;
  /** The words of a message read before. A message that was sent never changes, so they stand. */
  readonly known: (messageId: string) => string | undefined;
  /** Keeps the words of a message that was read. */
  readonly keep: (messageId: string, words: string) => void;
}

const NONE: WholeMessageSource = { read: undefined, known: () => undefined, keep: () => undefined };
const SourceContext = createContext<WholeMessageSource>(NONE);

/**
 * How the conversation reads a whole message whose line carries its beginning only. The
 * conversation keeps what was read, not the line: a line that left the list and came back stood at
 * its folded height and opened again, and a new connection read the message once more, so words the
 * person had open went when that reading failed (Orin, pli_e23acc81; pli_6e22da0c).
 */
export function WholeMessages({ read, children }: PropsWithChildren<{ read: ReadMessage }>) {
  const [words] = useState(() => new Map<string, string>());
  const source = useMemo<WholeMessageSource>(
    () => ({
      read,
      known: (messageId) => words.get(messageId),
      keep: (messageId, whole) => void words.set(messageId, whole),
    }),
    [read, words],
  );
  return <SourceContext value={source}>{children}</SourceContext>;
}

export function useWholeMessages(): WholeMessageSource {
  return useContext(SourceContext);
}
