import { createContext, useContext } from "react";

const OverContext = createContext(false);

/** Tells a row's item whether it says nothing any more (`itemsOver`). */
export const NoticeOver = OverContext.Provider;

export const useNoticeOver = (): boolean => useContext(OverContext);
