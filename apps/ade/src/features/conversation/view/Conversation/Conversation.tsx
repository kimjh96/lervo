import { type ReactNode, useContext, useLayoutEffect, useRef, useState } from "react";
import { Arriving, ownArrival, useViewBegun, useViewWait } from "@lervo/ui";

import styles from "./Conversation.module.css";
import { Questions } from "../questions-context";
import { useQuestionsView } from "./questions-view";
import type { ReplyOutbox } from "../../model/reply-outbox";
import { NOTHING_QUEUED, type QueuedSince } from "../../model/turns";
import { useConversationList } from "../conversation-list";
import { useJumpToLatest } from "./jump-to-latest";
import { ListPaces } from "../paced";
import { listPaces } from "../../model/pacing";
import { ConversationDock } from "../ConversationDock";
import { ConversationRow } from "../ConversationRow";
import { EarlierFailureLine } from "../EarlierFailureLine";
import { useEarlierPages } from "../earlier-pages";
import { useBoxHeight } from "./box-height";
import { useFoldedRows } from "./folded-rows";
import { ListEnd } from "../ListEnd";
import { lineOpener, useArrivals } from "./arrivals";
import { useOutgoing } from "./outgoing";
import { rowReads } from "../row-reads";
import { useTimeline } from "../timeline";
import { useViewMoves } from "../conversation-list";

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
  /** The replies the card sent, which show at the end until the session's copies arrive. */
  outbox?: ReplyOutbox | undefined;
  /** Counts the messages the person sent; each returns the view to the end, where it lands. */
  sends?: number | undefined;
}) {
  const opening = props.opening === true;
  const room = useTimeline(opening, props.outbox);
  const scroller = useRef<HTMLDivElement>(null);
  const flow = useRef<HTMLDivElement>(null);
  // A reply sent while the agent worked says it waits until that agent's next item arrives.
  const { window, sentRows, queued, arriving } = useOutgoing(
    props.outbox,
    room,
    props.queuedSince ?? NOTHING_QUEUED,
    opening,
  );
  // A streaming reply's row continues its pace when the list mounts it again.
  const [paces] = useState(listPaces);
  const arrives = useArrivals(arriving, room.entered);
  const dock = useRef<HTMLDivElement>(null);
  const earlier = useRef<HTMLDivElement>(null);
  const earlierHeight = useBoxHeight(earlier);
  const { over, held, silent } = useFoldedRows(window.items);
  const { writes, rowsShown, judged, jump: jumpDrawn } = useViewMoves(scroller, flow);
  const begun = useViewBegun();
  const list = useConversationList({
    scroller,
    window,
    sentRows,
    over: silent,
    held,
    changes: room.changes,
    failureHeight: earlierHeight,
    dock,
    continues: props.continues === true,
    arriving: useContext(Arriving) && !begun,
    writes,
    judged,
    stands: room.stands,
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
    opens,
    live,
    placed,
    follow,
  } = list;
  // Until its rows show, the view it opens in waits and the one before it stands on.
  useViewWait(placed === null && (opening || window.items.length > 0));
  const lineOpens = lineOpener(room.cameWith, arrives, list);
  const flowStart = rows.find(({ index }) => lies(index) === "flow")?.start ?? 0;
  const history = useEarlierPages(shown);
  useLayoutEffect(() => rowsShown(shown), [rowsShown, shown]);
  const jump = useJumpToLatest(scroller, props.sends ?? 0, props.onJumpToLatest, follow, () =>
    room.letIn(!window.hasLater),
  );
  const questions = useQuestionsView(room, !window.hasLater, room.letIn, list.showItem);

  return (
    <Questions value={questions}>
      <div className={styles.frame}>
        <div
          ref={scroller}
          className={styles.scroller}
          {...(begun && placed !== "now" ? ownArrival : {})}
          data-live={live ? "true" : undefined}
          role="log"
          aria-live="polite"
          // The log scrolls, so it takes keyboard focus for the arrow and page keys.
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
          tabIndex={0}
        >
          <div className={styles.list} data-placed={placed ?? undefined}>
            <EarlierFailureLine ref={earlier} onRetry={props.onRetryEarlier} />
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
                  const arrived = arrives(item.itemId);
                  return (
                    <ConversationRow
                      key={row.key}
                      item={item}
                      at={row.index}
                      lies={at}
                      fromFlow={at === "apart" ? (row.start ?? 0) - flowStart : undefined}
                      measure={row.index < 0 ? list.measureWaiting : list.measure}
                      marks={marks(row.index)}
                      arrived={arrived}
                      opens={arrived && opens(row)}
                      lineOpens={lineOpens(item.itemId)}
                      reads={rowReads(item, room, over, held, questions)}
                      history={history}
                      queued={queued.has(item.itemId)}
                      leads={leads}
                      lead={leads ? props.lead : undefined}
                    />
                  );
                })}
              </ListPaces>
            </div>
            <ListEnd length={virtualizer.getTotalSize()} />
          </div>
        </div>
        <ConversationDock
          ref={dock}
          live={live}
          onJump={jump}
          jumpRef={jumpDrawn}
          dock={props.dock}
        />
      </div>
    </Questions>
  );
}
