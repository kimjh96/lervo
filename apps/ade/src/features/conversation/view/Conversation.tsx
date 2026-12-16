import type { ConversationItem } from "@lervo/session-host-contract";
import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { FormattedMessage } from "react-intl";
import { Arriving, FloatingButton, Presence } from "@lervo/ui";

import { questionThreads } from "../model/question-fates";
import { mentionJudgments } from "../model/mention-judgments";
import { type RoomView, roomView } from "../model/room";
import { useRoomStore } from "../model/room-store";
import { useConversationStore } from "../model/store";
import styles from "./Conversation.module.css";
import { NoticesOver } from "./notices-over-context";
import { Questions, type QuestionsView } from "./questions-context";
import { ConversationItemView } from "./renderers";
import { useToolLineOpens, useToolLineToggles } from "./ToolLinesProvider";
import { queuedReplies, type TurnEnd, turnEnds } from "../model/turns";
import { useTurnSummaryOpens, useTurnSummaryToggles } from "./TurnSummariesProvider";
import { TurnSummaryLine } from "./TurnSummaryLine";
import { useLaterPage } from "./later-page";
import { MentionJudgmentProvider } from "./mention-judgment";
import { SpeakerLine } from "./SpeakerLine";
import { roomLayout } from "./room-layout";
import { BackedMention } from "./BackedMention";
import { UnsentMention } from "./UnsentMention";
import { useFollowLatest } from "./follow-latest";
import { useJumpToLatest } from "./jump-to-latest";
import { ReaderHolds, useHeldWindow } from "./held-window";
import { ListPaces } from "./paced";
import { listPaces } from "../model/pacing";
import { type RowMarks, rowMarks } from "./row-marks";
import { ArrivingRow } from "./ArrivingRow";
import { BeforeCommit } from "./BeforeCommit";
import { EarlierFailureLine } from "./EarlierFailureLine";
import { LatestFailureCard } from "./LatestFailureCard";
import { useDockHeight, useDockRoom } from "./dock-room";
import { useEndRow, useOver } from "./shown-rows";

/** A conversation with joined agents as one timeline of their sessions (Lervo ADE rooms). */
function useTimeline() {
  const lead = useConversationStore((store) => store.window);
  const leadAgentId = useRoomStore((store) => store.leadAgentId);
  const members = useRoomStore((store) => store.members);
  return useMemo(() => {
    const view = roomView(lead, leadAgentId, Object.values(members));
    // Each agent message's mentions as the core judged them; a lead's item has no speaker of its
    // own when no agent joined.
    const senderOf = (itemId: string) => view.speakers.get(itemId) ?? leadAgentId;
    const judgments = mentionJudgments(view.window.items, senderOf);
    return { ...view, judgments };
  }, [lead, leadAgentId, members]);
}

/**
 * A row's speaker line, when the speaker changes there, and its item, with the notices it waits
 * on and the core's judgment of its mentions.
 */
function RowItem(props: {
  item: ConversationItem;
  over: ReadonlySet<string>;
  room: Pick<ReturnType<typeof useTimeline>, "changes" | "speakers" | "judgments">;
  history: string | undefined;
}) {
  const { item, room } = props;
  return (
    <>
      <SpeakerPlace
        item={item}
        history={props.history}
        speaks={room.changes.has(item.itemId)}
        agentId={room.speakers.get(item.itemId)}
      />
      <NoticesOver over={props.over}>
        <MentionJudgmentProvider
          judgment={room.judgments.get(item.itemId) ?? null}
          Unsent={UnsentMention}
          Backed={BackedMention}
        >
          <ConversationItemView item={item} />
        </MentionJudgmentProvider>
      </NoticesOver>
    </>
  );
}

/**
 * One row of the conversation: its item, the mark of a reply that waits, its turn's line, and the
 * Lervo notice under the first message. The list places it `gap` below the row above it and
 * measures it as row `at`, counted from the end.
 */
function ConversationRow(props: {
  item: ConversationItem;
  at: number;
  measure: (node: HTMLDivElement | null) => void;
  gap: number;
  marks: RowMarks | undefined;
  last: boolean;
  arrived: boolean;
  room: Pick<ReturnType<typeof useTimeline>, "changes" | "speakers" | "judgments">;
  over: ReadonlySet<string>;
  history: string | undefined;
  later: string | undefined;
  queued: boolean;
  end: TurnEnd | undefined;
  leads: boolean;
  lead: ReactNode;
}) {
  return (
    <ArrivingRow
      measure={props.measure}
      data-index={props.at}
      {...props.marks}
      className={styles.row}
      // The conversation's last row leaves the room below it to the dock, so the working line sits
      // as far under a reply as under a tool line (pli_ddb19275).
      data-last={props.last ? "" : undefined}
      arrived={props.arrived}
      style={{ marginBlockStart: props.gap }}
    >
      <RowItem item={props.item} over={props.over} room={props.room} history={props.history} />
      <Presence className={styles.queued} enterOnMount={false}>
        {props.queued ? <FormattedMessage id="conversation.queued" /> : null}
      </Presence>
      <TurnEndLine end={props.end} later={props.later} />
      {/* motion: Lervo notices in the conversation */}
      {props.leads ? (
        <Presence className={styles.lead} enterOnMount={false}>
          {props.lead ?? null}
        </Presence>
      ) : null}
    </ArrivingRow>
  );
}

/**
 * An item's speaker line. It comes and goes with its space when agents join or a joined agent's
 * item lands between others. A row that mounts with it shows it at once, since the row arrives or
 * was already read, and so does a page of history that adds one: the place starts again with each
 * earlier page (`history`), so only a change while the conversation runs moves (2026-11-28). The
 * room a change of speaker keeps above the line is the line's own (`.speakerRoom`), so it comes and
 * goes with the line. The layout harness lays out a room with it.
 */
export function SpeakerPlace(props: {
  history: string | undefined;
  /** Whether the speaker changes at this item. */
  speaks: boolean;
  /** The agent the timeline names as the item's speaker, if any. */
  agentId: string | undefined;
  item: ConversationItem;
}) {
  const { item } = props;
  const peer = item.kind === "peer_message" ? item : undefined;
  // A message from another conversation ends its sender's line with where it came from.
  const origin =
    peer?.origin === undefined ? undefined : { origin: peer.origin, sentAtMs: peer.createdAtMs };
  return (
    <Presence key={props.history} enterOnMount={false}>
      {props.speaks ? (
        <div className={styles.speakerRoom}>
          <SpeakerLine agentId={props.agentId} reportedName={peer?.from} origin={origin} />
        </div>
      ) : null}
    </Presence>
  );
}

/**
 * The native conversation, virtualized: only items near the viewport mount, and their heights
 * are measured once per item. It follows the live end until the user scrolls up, by however
 * little, and then offers "Jump to latest" (ADE motion, "Following the stream"). Pages load at
 * either edge of the window. The rows lie in the list's own flow, between a spacer above and the
 * list's padding below, which stand for the rows not mounted and the room the view keeps under
 * them, and the list lays out from its end (pli_39f42f88).
 *
 * The conversation runs to the bottom of the window, and `dock`, such as the reply card, floats
 * over it on glass; the list keeps room for the dock below its last item. `dock` learns whether
 * the view is at the live end, so a part it hides away from the live end also leaves the focus
 * order instead of staying reachable while unseen.
 */
export function Conversation(props: {
  onLoadEarlier: () => void;
  /** Reads the earlier page that failed again; its line offers it only when it can succeed. */
  onRetryEarlier: () => void;
  onLoadLater: () => void;
  /** Shows the newest page; resolves whether the window reaches the live end. */
  onJumpToLatest: () => Promise<boolean>;
  dock: (live: boolean) => ReactNode;
  /** Shows the first items at once, when the view continues one already on screen. */
  continues?: boolean | undefined;
  /**
   * A Lervo notice under the first message, such as what the work started without. It belongs to
   * the conversation, so it scrolls with it instead of floating over it.
   */
  lead?: ReactNode;
  /** Whether the agent still works on the last turn, which then has no summary yet. */
  turnOpen?: boolean | undefined;
  /** When a reply was sent while the agent worked; such replies say they wait until it answers. */
  queuedSince?: number | null | undefined;
  /** Counts the messages the person sent; each returns the view to the end, where it lands. */
  sends?: number | undefined;
}) {
  const room = useTimeline();
  const scroller = useRef<HTMLDivElement>(null);
  const turnOpen = props.turnOpen === true;
  // Whether the agent still works is shown at the live end, so the list holds it with the window.
  const current = useMemo(() => ({ ...room.window, turnOpen }), [room.window, turnOpen]);
  const { window: held, holding } = useHeldWindow(current, scroller);
  // A streaming reply's row continues its pace when the list mounts it again.
  const [paces] = useState(listPaces);
  const arrived = useConversationStore((store) => store.arrived);
  // A joined agent's items enter as the lead's do (ADE motion, "A message arrives live").
  const roomArrived = useRoomStore((store) => store.arrived);
  const dock = useRef<HTMLDivElement>(null);
  const dockHeight = useDockHeight(dock);
  // A tool line or a turn's summary card the user opens or closes keeps its line in place.
  const toggles = useToolLineToggles() + useTurnSummaryToggles();
  const opens = useToolLineOpens() + useTurnSummaryOpens();
  // The rows read the window the list shows, which a page that lands below the reader may wait out
  // (`useKeptPlace`): their items, turn lines, and end change with it, never before it.
  const { window, shown, behind, virtualizer, live, placed, follow, before } = useFollowLatest({
    scroller,
    window: held,
    continues: props.continues === true,
    arriving: useContext(Arriving),
    toggles,
    opens,
    onLoadEarlier: () => props.onLoadEarlier(),
    onLoadLater: () => props.onLoadLater(),
  });
  const over = useOver(window.items);
  const end = useEndRow(shown, over, window.hasLater);
  // Each finished turn's last item carries the turn's line: its time, and the core's summary of it
  // where the core keeps one. A window that ends before the live end ends no turn at its last item.
  const goesOn = window.turnOpen || window.hasLater;
  const later = useLaterPage(window);
  const ends = useMemo(() => turnEnds(window.items, goesOn), [window.items, goesOn]);
  // A reply sent while the agent worked says it waits until the agent's next item arrives.
  const queuedSince = props.queuedSince ?? null;
  const queued = useMemo(
    () => queuedReplies(window.items, queuedSince),
    [window.items, queuedSince],
  );

  // The room under the rows for the dock holds still while the reader is away from the live end.
  const dockRoom = useDockRoom(dockHeight, live);
  // The list counts its rows from the end: row 0 is the newest item, `start` its distance from it.
  const rows = virtualizer.getVirtualItems();
  const above = virtualizer.getTotalSize() - (rows.at(-1)?.end ?? 0);
  const layout = roomLayout(rows);
  const jump = useJumpToLatest(props.sends ?? 0, props.onJumpToLatest, follow);
  const questions = useQuestionsView(room, !window.hasLater, (itemId) => {
    const index = shown.findIndex((item) => item.itemId === itemId);
    if (index !== -1) virtualizer.scrollToIndex(shown.length - 1 - index, { align: "center" });
  });

  return (
    <Questions view={questions}>
      <div className={styles.frame} style={{ "--dock-room": `${dockRoom}px` } as CSSProperties}>
        <div
          ref={scroller}
          className={styles.scroller}
          data-live={live ? "true" : undefined}
          role="log"
          aria-live="polite"
          // The log scrolls, so it takes keyboard focus for the arrow and page keys.
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
          tabIndex={0}
        >
          <div
            className={styles.list}
            data-placed={placed ?? undefined}
            // The room under the rows (`roomLayout`).
            {...layout.list}
          >
            <div aria-hidden style={{ blockSize: above }} />
            <BeforeCommit before={before}>
              <ReaderHolds value={holding}>
                <ListPaces value={paces}>
                  {[...layout.rows].reverse().map(({ row, ...place }) => {
                    const index = shown.length - 1 - row.index;
                    const item = shown[index];
                    if (item === undefined) return null;
                    return (
                      <ConversationRow
                        key={row.key}
                        item={item}
                        at={row.index}
                        measure={virtualizer.measureElement}
                        {...place}
                        marks={rowMarks(window.items, index + behind, over)}
                        last={index === end}
                        arrived={arrived.has(item.itemId) || roomArrived.has(item.itemId)}
                        room={room}
                        over={over}
                        history={window.items[0]?.itemId}
                        later={later}
                        queued={queued.has(item.itemId)}
                        end={ends.get(index + behind)}
                        leads={index === 0 && !window.hasEarlier}
                        lead={props.lead}
                      />
                    );
                  })}
                </ListPaces>
              </ReaderHolds>
            </BeforeCommit>
          </div>
          {/* The scroller lays out from its end, so this line stands above the list. */}
          <EarlierFailureLine window={window} onRetry={props.onRetryEarlier} />
        </div>
        <div ref={dock} className={styles.dock} data-live={live ? "true" : undefined}>
          <Presence arrival="rise" className={styles.jump}>
            {live ? null : (
              <div className={styles.jumpStack}>
                <LatestFailureCard window={window} />
                <FloatingButton onClick={jump}>
                  <FormattedMessage id="conversation.jumpToLatest" />
                </FloatingButton>
              </div>
            )}
          </Presence>
          {props.dock(live)}
        </div>
      </div>
    </Questions>
  );
}

/**
 * The questions as the rows and the card share them. The card shows the question the owner chose,
 * by its line or its asker's tab, while it waits, and otherwise the first one asked.
 */
function useQuestionsView(
  room: Pick<RoomView, "lanes" | "copies" | "speakers">,
  reachesEnd: boolean,
  scrollTo: (itemId: string) => void,
): QuestionsView {
  const { speakers } = room;
  // What became of each question with choices, and which still wait for the person (Lervo ADE
  // sessions, "Questions").
  const threads = useMemo(
    () => questionThreads(room.lanes, reachesEnd, room.copies),
    [room.lanes, room.copies, reachesEnd],
  );
  const leadAgentId = useRoomStore((store) => store.leadAgentId);
  const [chosen, setChosen] = useState<string | null>(null);
  const [focus, setFocus] = useState<QuestionsView["focus"]>({ seq: 0, to: "options" });
  // `reveal` stays one function while the rows it scrolls change.
  const scrolls = useRef(scrollTo);
  useLayoutEffect(() => {
    scrolls.current = scrollTo;
  });
  const reveal = useCallback((itemId: string) => scrolls.current(itemId), []);
  const show = useCallback((itemId: string, to: QuestionsView["focus"]["to"]) => {
    setChosen(itemId);
    setFocus((last) => ({ seq: last.seq + 1, to }));
  }, []);
  const { waiting } = threads;
  const shown = waiting.some((question) => question.itemId === chosen)
    ? chosen
    : (waiting[0]?.itemId ?? null);
  return useMemo(
    () => ({
      threads,
      askerOf: (itemId: string) => speakers.get(itemId) ?? leadAgentId,
      shown,
      show,
      reveal,
      focus,
    }),
    [threads, speakers, leadAgentId, shown, show, reveal, focus],
  );
}

/**
 * A finished turn's line under its last item. It comes when the turn ends and goes if the turn
 * opens again, fading with its space. A row that mounts with it, or whose line a page or a
 * reconnect brings or takes at the window's end, shows it at once: the place starts again with each
 * end that did not join live (`useLaterPage`), so only a turn that ends or opens live moves. A line a later page opened with
 * its space grew its row outside any commit of the list: each of the 11 strays of a scrollbar
 * drag over later pages came where that row had grown by 1.3 to 4.0 px (real window, drag-busy
 * scene, 2026-12-15; pli_2d58d28f).
 */
function TurnEndLine(props: { end: TurnEnd | undefined; later: string | undefined }) {
  const { end } = props;
  return (
    <Presence key={props.later} enterOnMount={false}>
      {end === undefined ? null : (
        <TurnSummaryLine turn={end.turn} window={end.window} elapsedMs={end.elapsedMs} />
      )}
    </Presence>
  );
}
