import { createContext, type PropsWithChildren, useContext } from "react";

/** Reads the whole of a message of the owner's by its number; none where it cannot be read. */
export type ReadMessage = ((messageId: string) => Promise<string>) | undefined;

const ReadContext = createContext<ReadMessage>(undefined);

/** How the conversation reads a whole message whose line carries its beginning only. */
export function WholeMessages(props: PropsWithChildren<{ read: ReadMessage }>) {
  return <ReadContext.Provider value={props.read}>{props.children}</ReadContext.Provider>;
}

export function useReadMessage(): ReadMessage {
  return useContext(ReadContext);
}
