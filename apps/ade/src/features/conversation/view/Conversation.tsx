import type { ConversationItem } from "@lervo/session-host-contract";
import {
  Fragment,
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
import { queuedReplies } from "../model/turns";
import { MentionJudgmentProvider } from "./mention-judgment";
import { SpeakerLine } from "./SpeakerLine";
import { BackedMention } from "./BackedMention";
import { UnsentMention } from "./UnsentMention";
import { useConversationList } from "./conversation-list";
import { useJumpToLatest } from "./jump-to-latest";
import { ListPaces } from "./paced";
import { listPaces } from "../model/pacing";
import { type RowMarks, rowMarks } from "./row-marks";
import { ArrivingRow } from "./ArrivingRow";
import { EarlierFailureLine } from "./EarlierFailureLine";
import { RowMeasurer } from "./RowMeasurer";
import { LatestFailureCard } from "./LatestFailureCard";
import { useBoxHeight } from "./box-height";
import { useDockRoom } from "./dock-room";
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
 * One row of the conversation: its item, the mark of a reply that waits, and the Lervo notice under
 * the first message.
 */
function ConversationRow(props: {
  item: ConversationItem;
  /** The row's index in the virtual list; a row measured out of sight has none. */
  at: number | undefined;
  measure: (node: HTMLDivElement | null) => void;
  marks: RowMarks | undefined;
  last: boolean;
  arrived: boolean;
  room: Pick<ReturnType<typeof useTimeline>, "changes" | "speakers" | "judgments">;
  over: ReadonlySet<string>;
  history: string | undefined;
  queued: boolean;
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
    >
      <RowItem item={props.item} over={props.over} room={props.room} history={props.history} />
      <Presence className={styles.queued} enterOnMount={false}>
        {props.queued ? <FormattedMessage id="conversation.queued" /> : null}
      </Presence>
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
 * The native conversation, virtualized in a scroller laid out from its top: only items near the
 * viewport mount, in reading order (`useConversationList`). An item that comes above the rows on
 * screen is measured out of sight first (`RowMeasurer`) and placed at that height, so the view
 * writes its scroll once for each earlier page that lands. It follows the live end until the user
 * scrolls up, by however little, and then offers "Jump to latest" (ADE motion, "Following the
 * stream"). Pages load at either edge of the window.
 *
 * The conversation runs to the bottom of the window, and `dock`, such as the reply card, floats
 * over it on glass; the list keeps room for the dock below its last item (`useDockRoom`), which
 * moves nothing above it. `dock` learns whether the view is at the live end, so a part it hides
 * away from the live end also leaves the focus order instead of staying reachable while unseen.
 */
export function Conversation(props: {
  onLoadEarlier: () => void;
  /** Reads the earlier page that failed again; its line offers it only when it can succeed. */
  onRetryEarlier: () => void;
  onLoadLater: () => void;
  /** Whether the reader stands at the live end; away from it, the window drops none of it. */
  onLiveEnd: (live: boolean) => void;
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
  /** When a reply was sent while the agent worked; such replies say they wait until it answers. */
  queuedSince?: number | null | undefined;
  /** Counts the messages the person sent; each returns the view to the end, where it lands. */
  sends?: number | undefined;
}) {
  const room = useTimeline();
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const rowsBox = useRef<HTMLDivElement>(null);
  const { window } = room;
  // A streaming reply's row continues its pace when the list mounts it again; a row measured out
  // of sight keeps its own, so measuring it advances no pace on screen.
  const [paces] = useState(listPaces);
  const [measuredPaces] = useState(listPaces);
  const arrived = useConversationStore((store) => store.arrived);
  // A joined agent's items enter as the lead's do (ADE motion, "A message arrives live").
  const roomArrived = useRoomStore((store) => store.arrived);
  const frame = useRef<HTMLDivElement>(null);
  const dock = useRef<HTMLDivElement>(null);
  const over = useOver(window.items);
  const list = useConversationList({
    scroller,
    content,
    rowsBox,
    // The rows start below the room above them, the earlier line's.
    scrollMargin: useBoxHeight(head),
    window,
    over,
    continues: props.continues === true,
    arriving: useContext(Arriving),
    onLoadEarlier: () => props.onLoadEarlier(),
    onLoadLater: () => props.onLoadLater(),
    onLiveEnd: (atLive) => props.onLiveEnd(atLive),
  });
  const { shown, behind, from, virtualizer, live, placed } = list;
  useDockRoom(dock, frame);
  const end = useEndRow(shown, over, window.hasLater);
  // A reply sent while the agent worked says it waits until the agent's next item arrives.
  const queuedSince = props.queuedSince ?? null;
  const queued = useMemo(
    () => queuedReplies(window.items, queuedSince),
    [window.items, queuedSince],
  );
  const jump = useJumpToLatest(props.sends ?? 0, props.onJumpToLatest, list.follow);
  const questions = useQuestionsView(room, !window.hasLater, (itemId) => {
    const index = shown.findIndex((item) => item.itemId === itemId);
    if (index >= from) virtualizer.scrollToIndex(index - from, { align: "center" });
  });
  const indexOf = useMemo(() => new Map(shown.map((item, at) => [item.itemId, at])), [shown]);
  // One row as the list places it or as it is measured out of sight, at `at` among `shown`.
  const row = (
    item: ConversationItem,
    at: number,
    index: number | undefined,
    measure: (node: HTMLDivElement | null) => void,
  ) => (
    <ConversationRow
      item={item}
      at={index}
      measure={measure}
      marks={rowMarks(window.items, at + behind, over)}
      last={item.itemId === end}
      // A row measured out of sight never arrives; it is placed still.
      arrived={index !== undefined && (arrived.has(item.itemId) || roomArrived.has(item.itemId))}
      room={room}
      over={over}
      history={window.items[0]?.itemId}
      queued={queued.has(item.itemId)}
      leads={at === 0 && !window.hasEarlier}
      lead={props.lead}
    />
  );
  const rows = virtualizer.getVirtualItems();
  const margin = virtualizer.options.scrollMargin;

  return (
    <Questions view={questions}>
      <div ref={frame} className={styles.frame}>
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
          <div ref={content} className={styles.list} data-placed={placed ?? undefined}>
            <div ref={head} className={styles.head}>
              <EarlierFailureLine
                window={window}
                holdsEarlier={list.holdsEarlier}
                onRetry={props.onRetryEarlier}
              />
            </div>
            {/* A box as tall as the placed rows, with the mounted rows lowered to where the first
                of them starts; the room above them stands for the rows not mounted. The rows lie
                in reading order, so the eye, assistive technology, and the focus meet them in one
                order. */}
            <div
              ref={rowsBox}
              className={styles.rowsBox}
              style={{ blockSize: virtualizer.getTotalSize() }}
            >
              <div
                className={styles.rows}
                style={{ paddingBlockStart: (rows[0]?.start ?? margin) - margin }}
              >
                <ListPaces value={paces}>
                  {rows.map((placedRow) => {
                    const at = from + placedRow.index;
                    const item = shown[at];
                    if (item === undefined) return null;
                    return (
                      <Fragment key={placedRow.key}>
                        {row(item, at, placedRow.index, virtualizer.measureElement)}
                      </Fragment>
                    );
                  })}
                </ListPaces>
              </div>
            </div>
            {/* The room under the newest row, which the dock covers. It follows the rows, so its
                height moves nothing above it. */}
            <div className={styles.endRoom} aria-hidden="true" />
            <ListPaces value={measuredPaces}>
              <RowMeasurer
                items={list.measuring}
                beforePaint={list.opening}
                onMeasured={list.onMeasured}
                row={(item, measure) =>
                  row(item, indexOf.get(item.itemId) ?? 0, undefined, measure)
                }
              />
            </ListPaces>
          </div>
        </div>
        <div ref={dock} className={styles.dock} data-live={live ? "true" : undefined}>
          <Presence arrival="rise" className={styles.jump}>
            {live ? null : (
              <div className={styles.jumpStack}>
                <LatestFailureCard window={room.window} />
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
