// The layout harness's long conversation, read back through its earlier pages (ADE motion,
// "Following the stream"; pli_8ba71878, pli_293eb314). It mounts the real `Conversation` over the
// real store with the newest page of a conversation eight pages long, of replies, messages, and tool
// lines of many heights, with a notice no later item ends and a turn longer than a page, and loads
// each earlier page a moment after the list asks, as the session host answers. The window keeps every
// page the reader reads back, and an agent keeps working at the live end the whole time: its reply
// grows by a few words each frame, as the session host streams it, and its items keep arriving.
// A reconnect that missed more than a page of them leaves the window ending before the live end, the
// one way a window has later pages to read.
// `scripts/layout-earlier.mjs` scrolls up through the pages, reconnects, and reads back down through
// the later pages to the live end, and reads, in every frame, whether the row the reader holds moved
// by anything but the scroll.
import type { ConversationItem } from "@lervo/session-host-contract";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { type IntlShape, RawIntlProvider } from "react-intl";

import { useConversationStore } from "../../src/features/conversation/model/store";
import {
  applyAppended,
  applyDelta,
  applyLatest,
  PAGE_ITEMS,
} from "../../src/features/conversation/model/window";
import { Conversation } from "../../src/features/conversation/view/Conversation";
import { ToolLinesProvider } from "../../src/features/conversation/view/ToolLinesProvider";
import { answers, earlierReads, laterOf, latestOf, liveEnd } from "./earlier-pages";

const PAGES = 8;

const sentence = "The change reads the limit from the configuration and keeps the old default.";

/**
 * Where the line that the repository has no work records stands. Only a newer such line ends it,
 * and none comes, so a later page never decides it (Bora on #1678).
 */
const INACTIVE_AT = 3 * PAGE_ITEMS + 10;
/** A turn longer than a page: the owner writes nothing from its start to its end. */
const LONG_TURN = { from: 4 * PAGE_ITEMS, to: 5 * PAGE_ITEMS + 40 };

/** The conversation's `position`th item: a mix of heights, the same on every run. */
function item(position: number): ConversationItem {
  const id = String(position);
  const kind = position % 7;
  if (position === INACTIVE_AT)
    return {
      kind: "lervo_notice",
      itemId: `n${id}`,
      createdAtMs: position,
      state: "complete",
      code: "work_inactive",
      parameters: {},
    };
  if (kind === 0 && !(position > LONG_TURN.from && position < LONG_TURN.to))
    return {
      kind: "user_message",
      itemId: `u${id}`,
      createdAtMs: position,
      state: "complete",
      text: `Check the login limit in step ${id}.`,
    };
  if (kind === 3 || kind === 5)
    return {
      kind: "tool_activity",
      itemId: `t${id}`,
      createdAtMs: position,
      state: "complete",
      tool: {
        name: "Edit",
        status: "succeeded",
        calls: 1,
        detail: {
          subject: { kind: "path", text: `src/login-${id}.ts` },
          counts: { added: 1, removed: 1 },
          preview: {
            format: "diff",
            lines: [
              "@@ -3,1 +3,1 @@",
              "-export const maximum = 64;",
              "+export const maximum = 1024;",
            ],
            omittedLines: 0,
            omittedAt: 0,
          },
        },
      },
    };
  return {
    kind: "agent_message",
    itemId: `a${id}`,
    createdAtMs: position,
    state: "complete",
    text: Array.from({ length: 1 + ((position * 5) % 9) }, () => sentence).join(
      position % 2 === 0 ? " " : "\n\n",
    ),
  };
}

const range = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => item(from + index));

const LINES = {};
const nothing = () => undefined;

/** How often the working agent's reply grows, the session host's delta pace. */
const STREAM_MS = 50;
/** How many of those deltas pass before the working agent's next item arrives. */
const DELTAS_PER_ITEM = 20;
/** The items a reconnect missed: more than a page, so the newest page no longer joins the window. */
const MISSED_ITEMS = 2 * PAGE_ITEMS + 30;

/**
 * The working agent at the live end: its next delta, its replies as the session host keeps them,
 * a reconnect that missed `MISSED_ITEMS` of them, and `arriveWithStep`, which makes the check's
 * next delta bring the agent's next item too.
 */
interface Work {
  readonly delta: () => void;
  readonly arriveWithStep: () => void;
  readonly reconnect: () => void;
  readonly replies: ReadonlyMap<number, ConversationItem>;
}

/**
 * Keeps an agent working at the live end, as the controller applies it: each delta extends its
 * reply, and every `DELTAS_PER_ITEM` deltas a new reply starts after it. The window takes neither
 * while it ends before the live end; the replies stay with the session host, which hands them back
 * with the later pages. Returns the delta, so a check can deliver one in the same moment the reader
 * turns the wheel.
 */
function work(from: number): Work {
  let next = from;
  let deltas = 0;
  const replies = new Map<number, ConversationItem>();
  const streaming = (position: number): ConversationItem => ({
    kind: "agent_message",
    itemId: `a${String(position)}`,
    createdAtMs: position,
    state: "streaming",
    text: "",
  });
  const arrive = () => {
    replies.set(next, streaming(next));
    const { window } = useConversationStore.getState();
    useConversationStore.setState({ window: applyAppended(window, [streaming(next)]) });
  };
  arrive();
  // Whether the check's next delta brings the next item, as an item can arrive in the same task as
  // the reader's step: the stream's own pace lands one there in one of `DELTAS_PER_ITEM` steps.
  let arrivesWithStep = false;
  const grow = (fromCheck: boolean) => {
    const { window } = useConversationStore.getState();
    deltas += 1;
    const text = deltas % 4 === 0 ? `${sentence}\n\n` : "The limit ";
    const reply = replies.get(next);
    if (reply?.kind === "agent_message") replies.set(next, { ...reply, text: reply.text + text });
    useConversationStore.setState({
      window: applyDelta(window, `a${String(next)}`, text),
      grownAt: { [`a${String(next)}`]: performance.now() },
    });
    const arrives = deltas % DELTAS_PER_ITEM === 0 || (fromCheck && arrivesWithStep);
    if (fromCheck) arrivesWithStep = false;
    if (arrives) {
      deltas = 0;
      next += 1;
      arrive();
    }
  };
  // The session host keeps the items the window missed, as mixed as any work's: replies, messages,
  // and tool lines a reader can open as they read down through them. The controller applies the
  // newest page on reconnect: it no longer holds the window's last item, so the window ends before
  // the live end.
  const reconnect = () => {
    for (const end = next + MISSED_ITEMS; next < end; next += 1) replies.set(next, item(next));
    replies.set(next, streaming(next));
    const newest = Array.from({ length: PAGE_ITEMS }, (_, index) =>
      replies.get(next - PAGE_ITEMS + 1 + index),
    ).filter((reply) => reply !== undefined);
    const { window } = useConversationStore.getState();
    useConversationStore.setState({
      window: applyLatest(window, { items: newest, hasEarlier: true, hasLater: false }),
    });
  };
  setInterval(() => grow(false), STREAM_MS);
  return {
    delta: () => grow(true),
    arriveWithStep: () => {
      arrivesWithStep = true;
    },
    reconnect,
    replies,
  };
}

/**
 * Shows the conversation's newest page at its live end, the window's full height. Returns the
 * working agent's next delta, `arriveWithStep`, which makes that delta bring its next item, a
 * reconnect that missed more than a page, whether the window holds the conversation's start, the
 * item the window ends at, which moves on as a later page lands, and the hold on later pages: `holdLater` keeps the next one the list asks for, `laterAsked` says
 * whether one waits, and `landLater` lands it at once and says whether one waited. `holdEarlier`,
 * `earlierAsked`, and `failEarlier` do the same for earlier pages, failing the read that waits.
 * `holdLatest`, `latestAsked`, `landLatest`, and `failLatest` do the same for the newest page a jump
 * asks for. The window opens with `opened` items, a page by default; `measure-list-mount.mjs`
 * opens it with as many as a reconnect's window holds (`MAX_WINDOW_ITEMS`). `mostItems` is the most
 * items the window has held since it opened, which the bound keeps at `MAX_WINDOW_ITEMS` however
 * many pages the reader reads (pli_3245e595).
 */
export function earlier(
  root: Root,
  intl: IntlShape,
  opened: number = PAGE_ITEMS,
): {
  delta: () => void;
  arriveWithStep: () => void;
  reconnect: () => void;
  holdsStart: () => boolean;
  mostItems: () => number;
  windowEnd: () => string | undefined;
  laterLanded: () => number;
  holdsLiveEnd: () => boolean;
  holdLater: () => void;
  laterAsked: () => boolean;
  landLater: () => boolean;
  holdEarlier: () => void;
  earlierAsked: () => boolean;
  failEarlier: () => boolean;
  holdLatest: () => void;
  latestAsked: () => boolean;
  landLatest: () => boolean;
  failLatest: () => boolean;
} {
  const total = PAGES * PAGE_ITEMS;
  useConversationStore.setState({
    sessionId: "ses_earlier",
    window: { items: range(total - opened, total), hasEarlier: true, hasLater: false },
    arrived: new Set(),
    grownAt: {},
    loadingEarlier: false,
    loadingLater: false,
    earlierFailure: null,
    latestFailure: null,
  });
  const { delta, arriveWithStep, reconnect, replies } = work(total);
  const at = (position: number) => (position < total ? item(position) : replies.get(position));
  const newest = () => total + replies.size;
  const later = answers();
  const latest = answers();
  const reads = earlierReads(at);
  let most = opened;
  useConversationStore.subscribe((state) => {
    most = Math.max(most, state.window.items.length);
  });
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <ToolLinesProvider conversation={LINES}>
          <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
            <Conversation
              onLoadEarlier={reads.load}
              onRetryEarlier={nothing}
              onLoadLater={laterOf(at, newest, later)}
              onLiveEnd={liveEnd}
              onJumpToLatest={latestOf(at, newest, latest)}
              dock={() => null}
            />
          </div>
        </ToolLinesProvider>
      </RawIntlProvider>,
    );
  });
  return {
    delta,
    arriveWithStep,
    reconnect: () => flushSync(reconnect),
    holdsStart: () => !useConversationStore.getState().window.hasEarlier,
    mostItems: () => most,
    windowEnd: () => useConversationStore.getState().window.items.at(-1)?.itemId,
    laterLanded: later.landed,
    holdsLiveEnd: () => !useConversationStore.getState().window.hasLater,
    holdLater: later.hold,
    laterAsked: later.asked,
    landLater: () => flushSync(later.land),
    holdEarlier: reads.hold,
    earlierAsked: reads.asked,
    failEarlier: () => flushSync(reads.fail),
    holdLatest: latest.hold,
    latestAsked: latest.asked,
    landLatest: () => flushSync(latest.land),
    failLatest: () => flushSync(latest.fail),
  };
}
