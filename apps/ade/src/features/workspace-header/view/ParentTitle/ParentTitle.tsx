import { useMemo } from "react";
import { ChevronRightIcon, Presence, TextButton } from "@lervo/ui";

import { nearestListedAncestor, type Workspace, useWorkspaceStore } from "../../../workspaces";
import styles from "./ParentTitle.module.css";

/**
 * A sub-conversation's parent, before its own title and quieter (ADR-0666): pressing it opens the
 * parent. Once the parent is closed, the nearest listed conversation above it shows instead, as
 * the sidebar nests it there. A top-level conversation, or one with nothing above it listed,
 * shows none.
 */
export function ParentTitle(props: { workspace: Workspace }) {
  const workspaces = useWorkspaceStore((store) => store.workspaces);
  const parent = useMemo(
    () =>
      nearestListedAncestor(
        props.workspace,
        new Map(workspaces.map((workspace) => [workspace.workspaceId, workspace])),
      ),
    [props.workspace, workspaces],
  );
  const select = useWorkspaceStore((store) => store.select);
  // It comes and goes in its own place, and a new parent crossfades in place, such as when the
  // parent closes and the nearest listed conversation above it shows instead (owner, 2026-11-29).
  return (
    <Presence as="span" contentKey={parent?.workspaceId ?? "none"}>
      {parent === undefined ? null : (
        <span className={styles.parentTrail}>
          <TextButton tone="quiet" shortens onClick={() => select(parent.workspaceId)}>
            {parent.title ?? parent.branch}
          </TextButton>
          <span className={styles.chevron}>
            <ChevronRightIcon size="sm" />
          </span>
        </span>
      )}
    </Presence>
  );
}
