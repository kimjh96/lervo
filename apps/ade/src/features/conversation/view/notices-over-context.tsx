import { createContext, type PropsWithChildren, useContext } from "react";

const OverContext = createContext<ReadonlySet<string>>(new Set());

/** The timeline's notices that say nothing any more, by item (`noticesOver`). */
export function NoticesOver(props: PropsWithChildren<{ over: ReadonlySet<string> }>) {
  return <OverContext.Provider value={props.over}>{props.children}</OverContext.Provider>;
}

export function useNoticeOver(itemId: string): boolean {
  return useContext(OverContext).has(itemId);
}
