import { createContext, useContext } from "react";

const OverContext = createContext<ReadonlySet<string>>(new Set());

/** The timeline's notices that say nothing any more, by item (`noticesOver`). */
export const NoticesOver = OverContext.Provider;

export function useNoticeOver(itemId: string): boolean {
  return useContext(OverContext).has(itemId);
}
