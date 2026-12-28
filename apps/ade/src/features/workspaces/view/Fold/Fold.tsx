import type { KeyboardEvent } from "react";
import { FoldMark } from "@lervo/ui";

import { useWorkspaceStore } from "../../model/store";

/**
 * The keys that fold a conversation's sub-conversations from its row: as in a macOS sidebar, the
 * right arrow unfolds it and the left arrow folds it, while Enter and Space open the conversation.
 */
export function useFoldKeys(workspaceId: string, folded: boolean) {
  const toggleFolded = useWorkspaceStore((store) => store.toggleFolded);
  return (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== (folded ? "ArrowRight" : "ArrowLeft")) return;
    event.preventDefault();
    toggleFolded(workspaceId);
  };
}

/**
 * The fold at the end of a row with sub-conversations, for the pointer; the keyboard folds from
 * the row (`useFoldKeys`).
 */
export function Fold(props: { workspaceId: string; folded: boolean }) {
  const toggleFolded = useWorkspaceStore((store) => store.toggleFolded);
  return <FoldMark open={!props.folded} onToggle={() => toggleFolded(props.workspaceId)} />;
}
