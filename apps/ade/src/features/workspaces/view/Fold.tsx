import type { KeyboardEvent } from "react";

import { ChevronDownIcon } from "../../../ui/icons";
import { useWorkspaceStore } from "../model/store";
import styles from "./WorkspaceList.module.css";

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
 * the row (`useFoldKeys`). Its target reaches the smallest target size without taking more space.
 */
export function Fold(props: { workspaceId: string; folded: boolean }) {
  const toggleFolded = useWorkspaceStore((store) => store.toggleFolded);
  return (
    <span
      className={styles.fold}
      data-folded={props.folded ? "" : undefined}
      aria-hidden="true"
      onClick={(event) => {
        // The fold is the row's own; the rest of the row opens the conversation.
        event.stopPropagation();
        toggleFolded(props.workspaceId);
      }}
    >
      {/* The chevron turns, as a tool line's caret does, rather than swapping icons in one frame
          (owner, 2026-11-29). */}
      <ChevronDownIcon size="sm" />
    </span>
  );
}
