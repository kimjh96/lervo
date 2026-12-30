import { createContext, useContext } from "react";

/** Whether the disclosure around a caret is open; null outside one. */
export const DisclosureOpen = createContext<boolean | null>(null);

export function useDisclosureOpen(): boolean {
  const open = useContext(DisclosureOpen);
  if (open === null) throw new Error("A disclosure caret renders inside a Disclosure.");
  return open;
}
