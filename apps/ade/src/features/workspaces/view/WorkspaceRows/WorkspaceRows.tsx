import type { ShownItem } from "@lervo/ui";

import type { NestedRow } from "../../model/nesting";
import { useWorkspaceStore } from "../../model/store";
import type { Workspace } from "../../model/types";
import styles from "./WorkspaceRows.module.css";
import { type RowSigns, WorkspaceRow } from "../WorkspaceRow/WorkspaceRow";
import { MovingRow } from "../MovingRow/MovingRow";

export function WorkspaceRows(props: {
  rows: readonly ShownItem<Workspace>[];
  moved: ReadonlySet<string>;
  placeKey: (workspace: Workspace) => string;
  places: ReadonlyMap<string, NestedRow>;
  revealed: ReadonlySet<string>;
  signs?: RowSigns | undefined;
}) {
  const { placeKey } = props;
  const arrived = useWorkspaceStore((store) => store.arrived);
  return (
    <ul className={styles.rows}>
      {props.rows.map(({ item: workspace, leaving }) => {
        const place = props.places.get(workspace.workspaceId);
        return (
          <MovingRow
            key={placeKey(workspace)}
            arrived={arrived.has(workspace.workspaceId) || props.moved.has(placeKey(workspace))}
            revealed={props.revealed.has(workspace.workspaceId)}
            leaving={leaving}
            depth={place?.depth ?? (workspace.parentWorkspaceId === undefined ? 0 : 1)}
          >
            <WorkspaceRow
              workspace={workspace}
              sub={place?.depth === 1}
              subs={place?.children ?? []}
              {...(props.signs === undefined ? {} : { signs: props.signs })}
            />
          </MovingRow>
        );
      })}
    </ul>
  );
}
