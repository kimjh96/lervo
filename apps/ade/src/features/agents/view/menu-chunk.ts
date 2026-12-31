import { useEffect } from "react";

import { useViewChunk, type ChunkState, type ViewChunk } from "../../../chunks";
import { agentsMenuUnavailable } from "../model/sheets";

/**
 * The state of a menu of the agents that loads as its own chunk; one opened before it has loaded
 * shows once it has. When the chunk could not load, the menu closes, and the agents' failure line says why
 * and offers Restart, since in headless WebKit a module that could not load failed again in the
 * same page.
 */
export function useMenuChunk<View>(chunk: ViewChunk<View>, onClose: () => void): ChunkState<View> {
  const state = useViewChunk(chunk);
  const code = state.kind === "failed" ? state.code : null;
  useEffect(() => {
    if (code === null) return;
    agentsMenuUnavailable(code);
    onClose();
  }, [code, onClose]);
  return state;
}
