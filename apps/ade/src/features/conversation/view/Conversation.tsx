import {
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Arriving } from "@lervo/ui";

import { questionThreads } from "../model/question-fates";
import type { RoomView } from "../model/room";
import { useRoomStore } from "../model/room-store";
import { useConversationStore } from "../model/store";
import styles from "./Conversation.module.css";
import { Questions, type QuestionsView } from "./questions-context";
import { NOTHING_QUEUED, queuedReplies, type QueuedSince } from "../model/turns";
import { useConversationList } from "./conversation-list";
import { useJumpToLatest } from "./jump-to-latest";
import { ListPaces } from "./paced";
import { listPaces } from "../model/pacing";
import { ConversationDock } from "./ConversationDock/ConversationDock";
import { ConversationRow } from "./ConversationRow/ConversationRow";
import { EarlierFailureLine } from "./EarlierFailureLine";
import { useBoxHeight } from "./box-height";
import { useOver } from "./shown-rows";
import { useTimeline } from "./timeline";
import { useViewMoves } from "./view-moves";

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
        <ConversationDock ref={dock} live={live} onJump={jump} dock={props.dock} />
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
