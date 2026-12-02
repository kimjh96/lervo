import { conversationOrder } from "@lervo/session-host-contract";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";

import { commandModifier } from "../../../platform/keyboard";
import { ChevronDownIcon, PlusIcon, PinIcon } from "../../../ui/icons";
import { InlineAlert } from "../../../ui/InlineAlert";
import { Kbd } from "../../../ui/Kbd";
import { ListRow } from "../../../ui/ListRow";
import { type ShownItem, useDepartingInPlace } from "../../../ui/departing";
import { useMoved, usePlaceKeys } from "../../../ui/moving";
import { scrollEdgesClass, useScrollEdges } from "../../../ui/scroll-edges";
import { useItemSpace } from "../../../ui/space";
import { StatusDot } from "../../../ui/StatusDot";
import { WorkingLabel } from "../../../ui/WorkingLabel";
import { Presence } from "../../../ui/Presence";
import { SectionHeading } from "../../../ui/SectionHeading";
import { useApplicationCommands, useListCache, useMenus } from "../../../ports";
import { changesConversations, renameConversation } from "../model/changes";
import { groupByRepository, workspaceStatus } from "../model/decisions";
import { nestedRows, type NestedRow, revealedRows } from "../model/nesting";
import { motion } from "../../../design/generated/motion";
import { useWorkspaceStore } from "../model/store";
import type { Workspace } from "../model/types";
import { showConversationMenu } from "./conversation-menu";
import { statusMessages } from "./messages";
import { TitleField } from "./TitleField";
import styles from "./WorkspaceList.module.css";

/**
 * A row's place: pinned or listed. A row that changes its place to another index is another row,
 * so pinning leaves its place and arrives at the top, and unpinning the other way (ADE motion,
 * "Moving a row"); one that stays where it was only changes its sign.
 */
const placeOf = (workspace: Workspace) => (workspace.pinnedAt === undefined ? "listed" : "pinned");
const workspaceKey = (workspace: Workspace) => workspace.workspaceId;

/** The signs another feature puts at the end of a conversation's row. */
/** A row's signs, with the sub-conversations its fold hides, whose work the row still shows. */
type RowSigns = (workspace: Workspace, folded: readonly Workspace[]) => ReactNode;

/**
 * A workspace row: one that arrives while the person watches opens its space and enters; one that
 * leaves fades and closes its space where it was (ADE motion, "Coming and going" and "Space").
 */
function Row(props: {
  arrived: boolean;
  /** Shown by an unfold of its parent: it opens its space and fades in, as folding in reverse. */
  revealed: boolean;
  leaving: boolean;
  /** 1 for a sub-conversation under its parent (ADR-0666). */
  depth: 0 | 1;
  children: ReactNode;
}) {
  const space = useItemSpace<HTMLLIElement>(props.arrived || props.revealed, props.leaving);
  // Only the row's first render says whether an unfold showed it, so its fade runs to the end.
  const [revealed] = useState(props.revealed && !props.arrived);
  return (
    <li
      ref={space}
      data-depth={props.depth === 1 ? "1" : undefined}
      data-arrived={props.arrived ? "true" : undefined}
      data-revealed={revealed ? "" : undefined}
      data-leaving={props.leaving ? "" : undefined}
      aria-hidden={props.leaving ? true : undefined}
      inert={props.leaving}
    >
      {props.children}
    </li>
  );
}

/** A repository's name, which arrives with its first row and leaves with its last. */
function Heading(props: { arrived: boolean; leaving: boolean; children: ReactNode }) {
  const space = useItemSpace<HTMLHeadingElement>(props.arrived, props.leaving);
  return (
    <h3
      ref={space}
      className={styles.repository}
      data-arrived={props.arrived ? "true" : undefined}
      data-leaving={props.leaving ? "" : undefined}
    >
      {props.children}
    </h3>
  );
}

/** A conversation's row, or its title's field while the person renames it in place. */
function WorkspaceRow(props: {
  workspace: Workspace;
  /** Whether the row is a sub-conversation under its parent, which reads quieter (ADR-0666). */
  sub: boolean;
  /** The row's own sub-conversations, which a fold hides or shows. */
  subs: readonly Workspace[];
  signs?: RowSigns;
}) {
  const intl = useIntl();
  const commands = useApplicationCommands();
  const lists = useListCache();
  const menus = useMenus();
  const { workspace } = props;
  const status = useWorkspaceStore((store) => workspaceStatus(workspace, store.statuses));
  const folded = useWorkspaceStore((store) => store.folded.has(workspace.workspaceId));
  const toggleFolded = useWorkspaceStore((store) => store.toggleFolded);
  // A folded parent shows what needs the person among its sub-conversations, and keeps showing who
  // works in it and under it, so folding never makes it look idle (owner, 2026-12-02).
  const subNeedsYou = useWorkspaceStore(
    (store) =>
      folded && props.subs.some((sub) => workspaceStatus(sub, store.statuses) === "needsYou"),
  );
  const current = useWorkspaceStore((store) => store.selected === workspace.workspaceId);
  const renaming = useWorkspaceStore((store) => store.renaming === workspace.workspaceId);
  const advertised = useWorkspaceStore((store) => store.advertisedCommands);
  const select = useWorkspaceStore((store) => store.select);
  const title = workspace.title ?? workspace.branch;
  const changes = changesConversations(advertised);
  // motion: Renaming in place
  if (renaming)
    return (
      <div className={styles.renaming}>
        <TitleField
          title={title}
          label={intl.formatMessage({ id: "workspaces.rename.label" })}
          className={styles.input}
          onDone={(renamed) => {
            useWorkspaceStore.setState({ renaming: null });
            if (renamed !== null)
              void renameConversation({ commands, lists }, workspace.workspaceId, renamed);
          }}
        />
      </div>
    );
  return (
    <ListRow
      current={current}
      onClick={() => select(workspace.workspaceId)}
      onContextMenu={(event) => {
        if (!changes.renames && !changes.pins) return;
        event.preventDefault();
        showConversationMenu({ intl, menus, commands, lists, changes }, workspace);
      }}
      quiet={props.sub && !current}
      {...(props.subs.length > 0 ? { expanded: !folded } : {})}
      // The working agents' marks show the work; the title stays as readable as any other.
      label={<WorkingLabel title={title} working={null} />}
      trailing={
        <span className={styles.signs}>
          {/* The marks keep their own place directly in the signs' flex group. Inside another
              place's block layer they sat on a line box, which WebKit made 19.2 px against the
              label's 18.9 px, so a working row grew (owner, 2026-12-02; ADE craft rules, 23). */}
          {props.signs?.(workspace, folded ? props.subs : [])}
          <Presence as="span" className={styles.sign}>
            {workspace.pinnedAt === undefined ? null : (
              <span role="img" aria-label={intl.formatMessage({ id: "workspaces.pinned" })}>
                <PinIcon size="sm" />
              </span>
            )}
          </Presence>
          <Presence as="span">
            {status === "needsYou" || subNeedsYou ? (
              <StatusDot label={intl.formatMessage(statusMessages.needsYou)} />
            ) : null}
          </Presence>
          <Presence as="span">
            {props.subs.length === 0 ? null : (
              <span
                className={styles.fold}
                data-folded={folded ? "" : undefined}
                aria-hidden="true"
                onClick={(event) => {
                  // The fold is the row's own; the rest of the row opens the conversation.
                  event.stopPropagation();
                  toggleFolded(workspace.workspaceId);
                }}
              >
                {/* The chevron turns, as a tool line's caret does, rather than swapping icons in
                    one frame (owner, 2026-11-29). */}
                <ChevronDownIcon size="sm" />
              </span>
            )}
          </Presence>
        </span>
      }
    />
  );
}

function WorkspaceRows(props: {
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
          <Row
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
          </Row>
        );
      })}
    </ul>
  );
}

/**
 * The rows the latest unfold showed, found in the render that unfolds, so they mount as arrivals,
 * and forgotten once they have entered, so a row that mounts later for another reason, such as a
 * project switch, does not open its space again.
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
  useEffect(() => {
    if (revealed.size === 0) return;
    const timer = setTimeout(() => setRevealed(new Set()), motion.enterMs);
    return () => clearTimeout(timer);
  }, [revealed]);
  return current;
}

/** "New work", the one row that starts a conversation, once the lists hold a project. */
function NewWork() {
  const intl = useIntl();
  const selected = useWorkspaceStore((store) => store.selected);
  const newWork = useWorkspaceStore((store) => store.newWork);
  // Work starts in a project, so "New work" shows once the lists are known to hold one; with none,
  // the start screen offers adding the first (ADE craft rules, 13).
  const hasProject = useWorkspaceStore(
    (store) => (store.loaded || store.cached) && store.repositories.length > 0,
  );
  return (
    <Presence>
      {hasProject ? (
        <ListRow
          current={selected === null}
          onClick={newWork}
          leading={<PlusIcon size="md" />}
          label={<FormattedMessage id="workspaces.new" />}
          trailing={
            <Kbd>
              {intl.formatMessage(
                { id: "keyboard.command" },
                {
                  modifier: commandModifier,
                  key: intl.formatMessage({ id: "workspaces.new.key" }),
                },
              )}
            </Kbd>
          }
        />
      ) : null}
    </Presence>
  );
}

/** A failed reload, or a refused rename or pin, as one line. */
function Failures() {
  const listFailure = useWorkspaceStore((store) => store.listFailure);
  const changeFailure = useWorkspaceStore((store) => store.changeFailure);
  return (
    <>
      <Presence className={styles.failure}>
        {listFailure === null ? null : (
          <InlineAlert size="caption">
            <FormattedMessage id="workspaces.unavailable" values={{ code: listFailure }} />
          </InlineAlert>
        )}
      </Presence>
      <Presence className={styles.failure}>
        {changeFailure === null ? null : (
          <InlineAlert size="caption">
            <FormattedMessage id="workspaces.changeFailed" values={{ code: changeFailure }} />
          </InlineAlert>
        )}
      </Presence>
    </>
  );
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
      <NewWork />
      <Failures />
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
            <Heading
              arrived={group.items.every(({ item }) => arrived.has(item.workspaceId))}
              leaving={group.items.every((row) => row.leaving)}
            >
              {group.repositoryName}
            </Heading>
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
