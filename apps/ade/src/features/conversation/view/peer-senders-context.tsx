import { createContext, type PropsWithChildren, useContext } from "react";

const SendersContext = createContext<ReadonlyMap<string, string>>(new Map());

/**
 * The agent that said each item, as the timeline decided it (`roomView`'s speakers): a peer
 * message is its sender's own only when the timeline gave it a sender, the same decision that
 * names its speaker line.
 */
export function PeerSenders(props: PropsWithChildren<{ speakers: ReadonlyMap<string, string> }>) {
  return <SendersContext.Provider value={props.speakers}>{props.children}</SendersContext.Provider>;
}

/** The agent the timeline names as `itemId`'s sender, or undefined. */
export function usePeerSender(itemId: string): string | undefined {
  return useContext(SendersContext).get(itemId);
}
