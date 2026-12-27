import type { Drafts } from "../../../ports";
import { bringBackStarts, settleCutOff, START_CARD, START_INTERRUPTED } from "./held-start";
import { type StartDraft, useStartStore } from "./store";

/** A draft the core can run: an instruction, or attachments to go alone, and a repository. */
export function canStart(draft: StartDraft, attached = false): boolean {
  return (draft.instruction.trim().length > 0 || attached) && draft.repository.length > 0;
}

/**
 * Keeps the start screen's instruction as a draft across reloads and restarts (ADE quality, "No
 * user input is lost"): it restores the stored instruction, then stores each change. A start that
 * the app's end cut off is back in the draft, and its code stays until the person acts. Returns the
 * unsubscribe function.
 */
export function bindStartDraft(drafts: Drafts): () => void {
  if (bringBackStarts(drafts))
    useStartStore.setState({ error: { code: START_INTERRUPTED, stage: null } });
  const stored = drafts.read(START_CARD);
  if (stored.length > 0 && useStartStore.getState().draft.instruction.length === 0)
    useStartStore.setState((store) => ({ draft: { ...store.draft, instruction: stored } }));
  return useStartStore.subscribe((state, previous) => {
    if (state.draft.instruction !== previous.draft.instruction)
      drafts.write(START_CARD, state.draft.instruction);
    if (state.error !== previous.error && previous.error?.code === START_INTERRUPTED)
      settleCutOff(drafts);
  });
}
