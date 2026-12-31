import {
  createContext,
  type PropsWithChildren,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";

/** Reads the whole of a message of the owner's by its number; none where it cannot be read. */
export type ReadMessage = ((messageId: string) => Promise<string>) | undefined;

/** The whole messages of one conversation: those read so far, and how to read another. */
export interface WholeMessageSource {
  readonly read: ReadMessage;
  /** The words of each message read, by its number. A sent message never changes, so they stand. */
  readonly words: ReadonlyMap<string, string>;
  /** Keeps the words of a message that was read, for every line that shows it. */
  readonly keep: (messageId: string, words: string) => void;
}

const NONE: WholeMessageSource = { read: undefined, words: new Map(), keep: () => undefined };
const SourceContext = createContext<WholeMessageSource>(NONE);

/**
 * How the conversation reads a whole message whose line carries its beginning only. The
 * conversation keeps what was read, not the line: a line that left the list and came back stood at
 * its folded height and opened again, and a new connection read the message once more, so words the
 * person had open went when that reading failed (Orin, pli_e23acc81; pli_6e22da0c).
 */
export function WholeMessages({ read, children }: PropsWithChildren<{ read: ReadMessage }>) {
  const [words, setWords] = useState<ReadonlyMap<string, string>>(() => new Map());
  const keep = useCallback((messageId: string, whole: string) => {
    setWords((kept) => (kept.has(messageId) ? kept : new Map(kept).set(messageId, whole)));
  }, []);
  const source = useMemo<WholeMessageSource>(() => ({ read, words, keep }), [read, words, keep]);
  return <SourceContext value={source}>{children}</SourceContext>;
}

export function useWholeMessages(): WholeMessageSource {
  return useContext(SourceContext);
}
