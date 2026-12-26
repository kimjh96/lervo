import type { ConversationItem } from "@lervo/session-host-contract";
import {
  memo,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { FormattedMessage } from "react-intl";
import { useShallow } from "zustand/react/shallow";
import { Arriving, FloatingButton, Presence } from "@lervo/ui";

import { useAgentStore } from "../../agents";
import { questionThreads } from "../model/question-fates";
import { mentionJudgments } from "../model/mention-judgments";
import { namedChanges, type RoomView, roomView } from "../model/room";
import { useRoomStore } from "../model/room-store";
import { useConversationStore } from "../model/store";
import { emptyWindow } from "../model/window";
import styles from "./Conversation.module.css";
import { NoticesOver } from "./notices-over-context";
import { Questions, type QuestionsView } from "./questions-context";
import { ConversationItemView } from "./renderers";
import { NOTHING_QUEUED, queuedReplies, type QueuedSince } from "../model/turns";
import { MentionJudgmentProvider } from "./mention-judgment";
import { SpeakerLine } from "./SpeakerLine";
import { BackedMention } from "./BackedMention";
import { UnsentMention } from "./UnsentMention";
import { useConversationList } from "./conversation-list";
import { useJumpToLatest } from "./jump-to-latest";
import { ListPaces } from "./paced";
import { listPaces } from "../model/pacing";
import type { RowMarks } from "./row-marks";
import { ArrivingRow } from "./ArrivingRow";
import { EarlierFailureLine } from "./EarlierFailureLine";
import { LatestFailureCard } from "./LatestFailureCard";
import { useBoxHeight } from "./box-height";
import type { RowLies } from "./rows-to-mount";
import { useOver } from "./shown-rows";
import { useViewMoves } from "./view-moves";
import { useLeadRows, useMemberRows } from "./window-rows";

/** The lanes of a conversation that shows none of its rows yet. */
const NO_LANES: ReturnType<typeof useMemberRows> = [];

/**
 * A conversation with joined agents as one timeline of their sessions (Lervo ADE rooms). One that
 * still opens has no rows until each session it opens with is read.
 */
function useTimeline(opening: boolean) {
  const leadRows = useLeadRows();
  const memberRows = useMemberRows();
  const lead = opening ? emptyWindow : leadRows;
  const members = opening ? NO_LANES : memberRows;
  const leadAgentId = useRoomStore((store) => store.leadAgentId);
  const listed = useAgentStore(useShallow((store) => store.agents.map((agent) => agent.agentId)));
  const view = useMemo(() => {
    const view = roomView(lead, leadAgentId, members);
    // Each agent message's mentions as the core judged them; a lead's item has no speaker of its
    // own when no agent joined.
    const senderOf = (itemId: string) => view.speakers.get(itemId) ?? leadAgentId;
    const judgments = mentionJudgments(view.window.items, senderOf);
    return { ...view, judgments };
  }, [lead, leadAgentId, members]);
  const changes = useMemo(() => namedChanges(view, listed), [view, listed]);
  return useMemo(() => ({ ...view, changes, listed }), [view, changes, listed]);
}

/**
 * A row's speaker line, when the speaker changes there, and its item, with the notices it waits
 * on and the core's judgment of its mentions.
 */
function RowItem(props: {
  item: ConversationItem;
  over: ReadonlySet<string>;
  room: Pick<ReturnType<typeof useTimeline>, "changes" | "speakers" | "judgments">;
  history: string;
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
 *
 * It is drawn again only when something it is given changes. Each step of a scroll renders the list,
 * and drew every mounted row again in the frame that mounts the next ones (pli_4077827d).
 */
const ConversationRow = memo(function ConversationRow(props: {
  item: ConversationItem;
  /** The row's index in the virtual list. */
  at: number;
  lies: RowLies;
  /** How far a row that lies apart stands from where the flow of those in view starts. */
  fromFlow: number | undefined;
  measure: (node: HTMLDivElement | null) => void;
  marks: RowMarks | undefined;
  arrived: boolean;
  /** Whether the view stands at the live end, which it keeps as an arriving row opens. */
  live: boolean;
  room: Pick<ReturnType<typeof useTimeline>, "changes" | "speakers" | "judgments">;
  over: ReadonlySet<string>;
  history: string;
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
      data-aside={props.lies === "aside" || undefined}
      data-apart={props.lies === "apart" || undefined}
      style={props.lies === "apart" ? { insetBlockStart: props.fromFlow } : undefined}
      arrived={props.arrived}
      opens={props.live && props.lies === "flow"}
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
});

/**
 * An item's speaker line. It comes and goes with its space when agents join or a joined agent's
 * item lands between others. A row that mounts with it shows it at once, since the row arrives or
 * was already read, and so do a page of history that adds one and the list of agents that names its
 * speaker: the place starts again with each earlier page and each other list (`history`), so only a
 * change while the conversation runs moves (2026-11-28). The room a change of speaker keeps above
 * the line is the line's own (`.speakerRoom`), so it comes and goes with the line. The layout
 * harness lays out a room with it.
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
 * The native conversation, virtualized: only items near the viewport mount, in reading order, each
 * measured as it mounts (`useConversationList`). It follows the live end until the user scrolls up,
 * by however little, and then offers "Jump to latest" (ADE motion, "Following the stream"). Pages
 * load at either edge of the window.
 *
 * The conversation runs to the bottom of the window, and `dock`, such as the reply card, floats
 * over it on glass; the list keeps room for the dock below its last item, which holds still while
 * the reader is away from the live end (`useDockRoom`). `dock` learns whether
 * the view is at the live end, so a part it hides away from the live end also leaves the focus
 * order instead of staying reachable while unseen.
 */
export function Conversation(props: {
  /** Whether the sessions it opens with are still being read, so it shows no row yet. */
  opening?: boolean | undefined;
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
  /** Since when each agent's replies wait; such replies say they wait until it answers. */
  queuedSince?: QueuedSince | undefined;
  /** Counts the messages the person sent; each returns the view to the end, where it lands. */
  sends?: number | undefined;
}) {
  const room = useTimeline(props.opening === true);
  const scroller = useRef<HTMLDivElement>(null);
  const flow = useRef<HTMLDivElement>(null);
  const { window } = room;
  // A streaming reply's row continues its pace when the list mounts it again.
  const [paces] = useState(listPaces);
  const arrived = useConversationStore((store) => store.arrived);
  // A joined agent's items enter as the lead's do (ADE motion, "A message arrives live").
  const roomArrived = useRoomStore((store) => store.arrived);
  const dock = useRef<HTMLDivElement>(null);
  const earlier = useRef<HTMLDivElement>(null);
  const earlierHeight = useBoxHeight(earlier);
  const over = useOver(window.items);
  const { writes, rowsShown } = useViewMoves(scroller, flow);
  const list = useConversationList({
    scroller,
    window,
    over,
    changes: room.changes,
    startRoom: earlierHeight,
    dock,
    continues: props.continues === true,
    arriving: useContext(Arriving),
    writes,
    onLoadEarlier: () => props.onLoadEarlier(),
    onLoadLater: () => props.onLoadLater(),
    onLiveEnd: (atLive) => props.onLiveEnd(atLive),
  });
  const {
    shown,
    behind,
    marks,
    startsConversation,
    virtualizer,
    rows,
    lies,
    live,
    placed,
    follow,
  } = list;
  // Drawn again as the view leaves or reaches the live end, never for a step of a scroll.
  const { dock: dockAt } = props;
  const docked = useMemo(() => dockAt(live), [dockAt, live]);
  const flowStart = rows.find(({ index }) => lies(index) === "flow")?.start ?? 0;
  const history = [shown[0]?.itemId, ...room.listed].join(" ");
  useLayoutEffect(() => rowsShown(shown), [rowsShown, shown]);
  // A reply sent while the agent worked says it waits until that agent's next item arrives.
  const queuedSince = props.queuedSince ?? NOTHING_QUEUED;
  const queued = useMemo(() => queuedReplies(room, queuedSince), [room, queuedSince]);
  const jump = useJumpToLatest(scroller, props.sends ?? 0, props.onJumpToLatest, follow);
  const questions = useQuestionsView(room, !window.hasLater, (itemId) => {
    const index = shown.findIndex((item) => item.itemId === itemId);
    if (index !== -1) virtualizer.scrollToIndex(index, { align: "center" });
  });

  return (
    <Questions view={questions}>
      <div className={styles.frame}>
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
            <EarlierFailureLine
              ref={earlier}
              startsConversation={startsConversation}
              onRetry={props.onRetryEarlier}
            />
            {/* The rows around the view lie in one flow that starts where the first of them does, so
                each keeps its place under the one before it in the frame that one changes height.
                Rows above, mounted only to be measured, are laid aside (`.row[data-aside]`), and
                those of the other place the view may stand at, apart (`.row[data-apart]`). They
                are placed by layout, never by a transform, which kept memory (`.list`). */}
            <div ref={flow} className={styles.rows} style={{ insetBlockStart: flowStart }}>
              <ListPaces value={paces}>
                {rows.map((row) => {
                  const item = window.items[row.index + behind];
                  if (item === undefined) return null;
                  const at = lies(row.index);
                  const leads = row.index === 0 && startsConversation;
                  return (
                    <ConversationRow
                      key={row.key}
                      item={item}
                      at={row.index}
                      lies={at}
                      fromFlow={at === "apart" ? (row.start ?? 0) - flowStart : undefined}
                      measure={row.index < 0 ? list.measureWaiting : list.measure}
                      marks={marks(row.index)}
                      arrived={arrived.has(item.itemId) || roomArrived.has(item.itemId)}
                      live={live}
                      room={room}
                      over={over}
                      history={history}
                      queued={queued.has(item.itemId)}
                      leads={leads}
                      lead={leads ? props.lead : undefined}
                    />
                  );
                })}
              </ListPaces>
            </div>
            {/* The list is as long as this mark is far down. A box that tall, given a new height at
                each arrival, had the whole window drawn again (`.end`). */}
            <div
              className={styles.end}
              data-list-end=""
              style={{ insetBlockEnd: `calc(100% - ${virtualizer.getTotalSize()}px)` }}
            />
          </div>
        </div>
        <div ref={dock} className={styles.dock} data-live={live ? "true" : undefined}>
          {/* Each glass is its own `Presence`'s child: one inside a wrapper that rose would fade by
              its opacity, and WebKit draws no blur on it then (ADE motion, principle 13). */}
          <div className={styles.jump}>
            <LatestFailureCard live={live} />
            <Presence arrival="rise">
              {live ? null : (
                <FloatingButton onClick={jump}>
                  <FormattedMessage id="conversation.jumpToLatest" />
                </FloatingButton>
              )}
            </Presence>
          </div>
          {docked}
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
