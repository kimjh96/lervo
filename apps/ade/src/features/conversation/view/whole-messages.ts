import { createContext, useContext } from "react";

/** Reads the whole of a message of the owner's by its number; none where it cannot be read. */
export type ReadMessage = ((messageId: string) => Promise<string>) | undefined;

const ReadContext = createContext<ReadMessage>(undefined);

/** How the conversation reads a whole message whose line carries its beginning only. */
export const WholeMessages = ReadContext.Provider;

export function useReadMessage(): ReadMessage {
  return useContext(ReadContext);
}
