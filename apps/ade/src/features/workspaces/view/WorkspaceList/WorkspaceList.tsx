import { conversationOrder } from "@lervo/session-host-contract";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useIntl } from "react-intl";
import {
  dropAfterShown,
  Presence,
  scrollEdgesClass,
  SectionHeading,
  useDepartingInPlace,
  useMoved,
  usePlaceKeys,
  useScrollEdges,
} from "@lervo/ui";

import { groupByRepository } from "../../model/decisions";
import { nestedRows, type NestedRow, revealedRows } from "../../model/nesting";
import { useWorkspaceStore } from "../../model/store";
import type { Workspace } from "../../model/types";
import { NewWork } from "../NewWork/NewWork";
import styles from "./WorkspaceList.module.css";
import type { RowSigns } from "../WorkspaceRow/WorkspaceRow";
import { ListsWait } from "../ListsWait/ListsWait";
import { ListFailures } from "../ListFailures/ListFailures";
import { WorkspaceRows } from "../WorkspaceRows/WorkspaceRows";
import { RepositoryHeading } from "../RepositoryHeading/RepositoryHeading";

/**
 * A row's place: pinned or listed. A row that changes its place to another index is another row,
 * so pinning leaves its place and arrives at the top, and unpinning the other way (ADE motion,
 * "Moving a row"); one that stays where it was only changes its sign.
 */
const placeOf = (workspace: Workspace) => (workspace.pinnedAt === undefined ? "listed" : "pinned");

const workspaceKey = (workspace: Workspace) => workspace.workspaceId;

/**
 * The rows the latest unfold showed, found in the render that unfolds, so they mount as arrivals,
 * and forgotten once that render is shown, so a row that mounts later for another reason, such as
 * a project switch, does not open its space again. Each row reads it once, when it mounts.
 */
function useRevealed(folded: ReadonlySet<string>, rows: readonly NestedRow[]): ReadonlySet<string> {
  const [seen, setSeen] = useState(folded);
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());
  let current = revealed;
  if (seen !== folded) {
    current = revealedRows(seen, folded, rows);
    setSeen(folded);
    setRevealed(current);
  }
  useEffect(() => dropAfterShown(revealed, setRevealed), [revealed]);
  return current;
}

/**
 * "New work" and the workspaces, with each workspace's live status, the pinned ones first. With a
 * project selected in the switcher, only its workspaces show, and selecting another project
 * crossfades the rows in place; without one, the workspaces group by repository. A row that
 * arrived after the first load enters with the arrival motion once, when it mounts; loaded rows
 * stay still. A removed row fades out where it was, and a pinned or unpinned one moves to its new
 * place. A repository's name arrives with its first row and leaves with its last.
 */
export function WorkspaceList(props: {
  projectId: string | null;
  /** Whether the session host is connected; until it is, the footer names the wait instead. */
  connected: boolean;
  /** Whether the main area shows new work, so its row reads as current. */
  newWorkShown: boolean;
  /** What sits directly under "New work", such as the starts that failed. */
  underNewWork?: ReactNode;
  /** What sits between "New work" and the conversations, such as the project's agents. */
  beforeRows?: ReactNode;
  /** What a row shows at its end before its pin, such as the marks of the agents working in it. */
  rowSigns?: RowSigns;
  /** Whether a "Conversations" heading names the rows, as it does below the agents; it shows only
   * over rows. */
  conversationsHeading?: boolean;
}) {
  const intl = useIntl();
  const workspaces = useWorkspaceStore((store) => store.workspaces);
  const arrived = useWorkspaceStore((store) => store.arrived);
  const folded = useWorkspaceStore((store) => store.folded);
  // Sub-conversations show under their parent unless it is folded (ADR-0666).
  const nested = useMemo(
    () => nestedRows(conversationOrder(workspaces), folded),
    [workspaces, folded],
  );
  const ordered = useMemo(() => nested.map((row) => row.workspace), [nested]);
  const places = useMemo(
    () => new Map(nested.map((row) => [row.workspace.workspaceId, row])),
    [nested],
  );
  const revealed = useRevealed(folded, nested);
  // Departures and moves are tracked over every workspace, so switching projects never reads as
  // removal.
  const placeKey = usePlaceKeys(ordered, placeOf, workspaceKey);
  const all = useDepartingInPlace(ordered, placeKey);
  const moved = useMoved(ordered, placeKey, workspaceKey);
  const { projectId } = props;
  const shown = all.filter(({ item }) => projectId === null || item.projectId === projectId);
  const scroller = useScrollEdges<HTMLElement>();

  return (
    <section
      ref={scroller}
      className={`${styles.list} ${scrollEdgesClass}`}
      aria-label={intl.formatMessage({ id: "workspaces.label" })}
    >
      <NewWork current={props.newWorkShown} />
      {props.underNewWork}
      <ListsWait connected={props.connected} />
      <ListFailures />
      {props.beforeRows}
      <Presence>
        {props.conversationsHeading === true && projectId !== null && shown.length > 0 ? (
          <SectionHeading label={intl.formatMessage({ id: "workspaces.conversations" })} />
        ) : null}
      </Presence>
      {projectId !== null ? (
        <Presence contentKey={projectId} className={styles.project}>
          <WorkspaceRows
            rows={shown}
            moved={moved}
            placeKey={placeKey}
            places={places}
            revealed={revealed}
            signs={props.rowSigns}
          />
        </Presence>
      ) : (
        groupByRepository(shown, (row) => row.item.repositoryName).map((group) => (
          <div key={group.repositoryName}>
            <RepositoryHeading
              arrived={group.items.every(({ item }) => arrived.has(item.workspaceId))}
              leaving={group.items.every((row) => row.leaving)}
            >
              {group.repositoryName}
            </RepositoryHeading>
            <WorkspaceRows
              rows={group.items}
              moved={moved}
              placeKey={placeKey}
              places={places}
              revealed={revealed}
              signs={props.rowSigns}
            />
          </div>
        ))
      )}
    </section>
  );
}
