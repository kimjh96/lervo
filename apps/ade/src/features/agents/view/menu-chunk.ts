import { useEffect } from "react";

import { useViewChunk, type ViewChunk } from "../../../chunks";
import { agentsMenuUnavailable } from "../model/sheets";

/**
 * A menu of the agents, from its chunk, or null until it has loaded; one opened before then shows
 * once it has. When the chunk could not load, the menu closes, and the agents' failure line says why
 * and offers Restart, since in headless WebKit a module that could not load failed again in the
 * same page.
 */
export function useMenuChunk<View>(chunk: ViewChunk<View>, onClose: () => void): View | null {
  const state = useViewChunk(chunk);
  const code = state.kind === "failed" ? state.code : null;
  useEffect(() => {
    if (code === null) return;
    agentsMenuUnavailable(code);
    onClose();
  }, [code, onClose]);
  return state.kind === "loaded" ? state.view : null;
}
