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

import { noticesOver } from "../model/notices-over";
import { questionThreads } from "../model/question-fates";
import { repeatedMessages } from "../model/repeated-messages";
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
import { undecidedFrom } from "../model/undecided-rows";
import { useTurnSummaryOpens, useTurnSummaryToggles } from "./TurnSummariesProvider";
import { TurnSummaryLine } from "./TurnSummaryLine";
import { MentionJudgmentProvider } from "./mention-judgment";
import { SpeakerLine } from "./SpeakerLine";
import { BackedMention } from "./BackedMention";
import { UnsentMention } from "./UnsentMention";
import { useFollowLatest, useJumpToLatest } from "./follow-latest";
import { ReaderHolds, useHeldWindow } from "./held-window";
import { ListPaces } from "./paced";
import { listPaces } from "../model/pacing";
import { rowMarks } from "./row-marks";
import { ArrivingRow } from "./ArrivingRow";
import { showsNothing } from "../model/shown-items";
import { useDockHeight, useDockRoom } from "./dock-room";

/**
 * The items a window shows. A row depends on the items before it: its spacing and speaker line on
 * the one just before, and a turn's closing line on the turn's first message. So a window with
 * earlier history shows from its first whole turn, and keeps what comes before only as context.
 * The rows shown then never change when the page before them lands; they did, and their words
 * moved while the virtualizer held their tops in place (2026-11-28). A turn's closing line also
 * depends on what follows its last item, so a window with later history shows only the items whose
 * row is decided (`undecidedFrom`), its turn line and whether it still shows, and keeps the rest as
 * context. The list lays out from its end,
 * so a line that opened on the last row as the later page landed moved every row above it, the
 * reader's too, by the line's 31.5 px (pli_39f42f88).
 */
function useShownItems(window: {
  items: readonly ConversationItem[];
  hasEarlier: boolean;
  hasLater: boolean;
}) {
  const behind = useMemo(() => {
    if (!window.hasEarlier || window.items.length < 2) return 0;
    const turn = window.items.findIndex((item, index) => index > 0 && item.kind === "user_message");
    return turn === -1 ? 1 : turn;
  }, [window.items, window.hasEarlier]);
  const ahead = useMemo(
    () => (window.hasLater ? undecidedFrom(window.items) : window.items.length),
    [window.items, window.hasLater],
  );
  const shown = useMemo(
    () => window.items.slice(behind, Math.max(ahead, behind + 1)),
    [window.items, behind, ahead],
  );
  return { behind, shown };
}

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

/** The notices that are over and the messages a later copy repeats: they show nothing any more. */
function useOver(items: readonly ConversationItem[]): ReadonlySet<string> {
  return useMemo(() => new Set([...noticesOver(items), ...repeatedMessages(items)]), [items]);
}

/**
 * The index of the row that ends the conversation, or -1 while later items are still to load: its
 * last row that shows something. A turn's end mark or the core's backed names after a reply draw
 * nothing, so the reply before them is the end; marking the mark left the reply's 14 px below it
 * and the line 34 px under the reply (Orin on #1394).
 */
function useEndRow(
  shown: readonly ConversationItem[],
  over: ReadonlySet<string>,
  hasLater: boolean,
): number {
  return useMemo(
    () => (hasLater ? -1 : shown.findLastIndex((item) => !showsNothing(item, over))),
    [shown, over, hasLater],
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
 * either edge of the window. The rows lie in the list's own flow, between two spacers that stand
 * for the rows not mounted, and the list lays out from its end, so the browser alone keeps the
 * rows the user reads in place as rows above them mount, are measured, or land (pli_39f42f88).
 *
 * The conversation runs to the bottom of the window, and `dock`, such as the reply card, floats
 * over it on glass; the list keeps room for the dock below its last item. `dock` learns whether
 * the view is at the live end, so a part it hides away from the live end also leaves the focus
 * order instead of staying reachable while unseen.
 */
export function Conversation(props: {
  onLoadEarlier: () => void;
  onLoadLater: () => void;
  onJumpToLatest: () => void;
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
  const { window, holding } = useHeldWindow(current, scroller);
  // A streaming reply's row continues its pace when the list mounts it again.
  const [paces] = useState(listPaces);
  const { behind, shown } = useShownItems(window);
  const over = useOver(window.items);
  const end = useEndRow(shown, over, window.hasLater);
  const arrived = useConversationStore((store) => store.arrived);
  // A joined agent's items enter as the lead's do (ADE motion, "A message arrives live").
  const roomArrived = useRoomStore((store) => store.arrived);
  const dock = useRef<HTMLDivElement>(null);
  const dockHeight = useDockHeight(dock);
  // A tool line or a turn's summary card the user opens or closes keeps its line in place.
  const toggles = useToolLineToggles() + useTurnSummaryToggles();
  const opens = useToolLineOpens() + useTurnSummaryOpens();
  // Each finished turn's last item carries the turn's line: its time, and the core's summary of it
  // where the core keeps one. A window that ends before the live end ends no turn at its last item.
  const goesOn = window.turnOpen || window.hasLater;
  const ends = useMemo(() => turnEnds(window.items, goesOn), [window.items, goesOn]);
  // A reply sent while the agent worked says it waits until the agent's next item arrives.
  const queuedSince = props.queuedSince ?? null;
  const queued = useMemo(
    () => queuedReplies(window.items, queuedSince),
    [window.items, queuedSince],
  );

  const { virtualizer, live, placed, follow } = useFollowLatest({
    scroller,
    items: shown,
    hasEarlier: window.hasEarlier,
    hasLater: window.hasLater,
    continues: props.continues === true,
    arriving: useContext(Arriving),
    dockHeight,
    toggles,
    opens,
    onLoadEarlier: () => props.onLoadEarlier(),
    onLoadLater: () => props.onLoadLater(),
  });
  // The room under the rows for the dock holds still while the reader is away from the live end.
  const dockRoom = useDockRoom(dockHeight, live);
  // The list counts its rows from the end: row 0 is the newest item, `start` its distance from it.
  const rows = virtualizer.getVirtualItems();
  const above = virtualizer.getTotalSize() - (rows.at(-1)?.end ?? 0);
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
          <div className={styles.list} data-placed={placed ?? undefined}>
            <div aria-hidden style={{ blockSize: above }} />
            <ReaderHolds value={holding}>
              <ListPaces value={paces}>
                {[...rows].reverse().map((row, at, top) => {
                  const index = shown.length - 1 - row.index;
                  const item = shown[index];
                  if (item === undefined) return null;
                  // The room between this row and the one above it, which stand for rows not mounted.
                  const gap = (top[at - 1]?.start ?? row.end) - row.end;
                  return (
                    <ArrivingRow
                      key={row.key}
                      measure={virtualizer.measureElement}
                      data-index={row.index}
                      {...rowMarks(window.items, index + behind, over)}
                      className={styles.row}
                      // The conversation's last row leaves the room below it to the dock, so the
                      // working line sits as far under a reply as under a tool line (pli_ddb19275).
                      data-last={index === end ? "" : undefined}
                      arrived={arrived.has(item.itemId) || roomArrived.has(item.itemId)}
                      style={{ marginBlockStart: gap }}
                    >
                      <RowItem
                        item={item}
                        over={over}
                        room={room}
                        history={window.items[0]?.itemId}
                      />
                      <Presence className={styles.queued} enterOnMount={false}>
                        {queued.has(item.itemId) ? (
                          <FormattedMessage id="conversation.queued" />
                        ) : null}
                      </Presence>
                      <TurnEndLine end={ends.get(index + behind)} />
                      {/* motion: Lervo notices in the conversation */}
                      {index === 0 && !window.hasEarlier ? (
                        <Presence className={styles.lead} enterOnMount={false}>
                          {props.lead ?? null}
                        </Presence>
                      ) : null}
                    </ArrivingRow>
                  );
                })}
              </ListPaces>
            </ReaderHolds>
            <div aria-hidden style={{ blockSize: rows[0]?.start ?? 0 }} />
          </div>
        </div>
        <div ref={dock} className={styles.dock} data-live={live ? "true" : undefined}>
          <Presence arrival="rise" className={styles.jump}>
            {live ? null : (
              <FloatingButton onClick={jump}>
                <FormattedMessage id="conversation.jumpToLatest" />
              </FloatingButton>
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
 * opens again, fading with its space; a row that mounts with it shows it at once.
 */
function TurnEndLine(props: { end: TurnEnd | undefined }) {
  const { end } = props;
  return (
    <Presence enterOnMount={false}>
      {end === undefined ? null : (
        <TurnSummaryLine turn={end.turn} window={end.window} elapsedMs={end.elapsedMs} />
      )}
    </Presence>
  );
}
