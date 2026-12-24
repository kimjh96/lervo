// The main area harness's page (ADE motion, "Changing views"; ADE convention, "Testing"). It mounts
// the window's real height chain: the frame's grid, the main area, `ViewPresence`, `MainView`, the
// pane header, and the real virtualized conversation over the real store, with the reply card on
// glass in its dock. A driver shows a conversation of thousands of messages and reads whether the
// header, the list, and the reply card stay inside the window. Short fixtures cannot show a view
// that grows to its content's height: on 2026-12-05 ADE 0.22.1 did, in a long conversation only.
// It also ends a conversation with tool lines, a reply, or a notice while an agent works, so a
// driver reads the room above the working line under each, and brings items to its live end, so a
// driver follows how far each arrival moves the rows already there, or another agent's item between
// two of its rows, as `roomView` places one that reaches the app late.
// It opens a conversation in the app's own pane too, which waits for its first window under
// "Opening the conversation".
// `scripts/check-main-area.mjs` drives it in WebKit through `__mainArea`.
//
// It lives outside `src`, as the catalog does, and reaches the conversation's internals on
// purpose: the app's own bundle never includes it.
import type { ConversationItem } from "@lervo/session-host-contract";
import { type ReactNode, useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { createIntl, RawIntlProvider } from "react-intl";

import {
  InputCard,
  InputField,
  PaneHeader,
  startMotionsOnTheirFrame,
  ViewPresence,
} from "@lervo/ui";
import "../../src/app/global.css";
import "@lervo/ui/motion.css";
import frame from "../../src/app/Frame.module.css";
import { FrameBox } from "../../src/app/FrameBox";
import { MainView } from "../../src/app/MainView";
import { appendLive } from "../../src/features/conversation/model/live-append";
import { useRoomStore } from "../../src/features/conversation/model/room-store";
import { type ReadPage, readLatest } from "../../src/features/conversation/model/history-reads";
import {
  holdConversationStore,
  useConversationStore,
} from "../../src/features/conversation/model/store";
import {
  applyDelta,
  applyReaderAtLiveEnd,
  PAGE_ITEMS,
} from "../../src/features/conversation/model/window";
import type { ConversationSource } from "../../src/features/conversation/model/source";
import { Conversation } from "../../src/features/conversation/view/Conversation";
import { ConversationPane } from "../../src/features/conversation/view/ConversationPane";
import pane from "../../src/features/conversation/view/ConversationPane.module.css";
import { StatusLine } from "../../src/features/conversation/view/StatusLine";
import { ToolLinesProvider } from "../../src/features/conversation/view/ToolLinesProvider";
import { defaultLocale, messagesFor, withMessages } from "../../src/i18n/catalog";
import { type Adapters, AdaptersProvider } from "../../src/ports/context";
import type { ViewMove } from "../../src/ports/view-moves";

import { type Ending, endingOf, itemsOf, read, words } from "./conversation-items";
import { loadEarlier, pagesRead, readBack, readWhole } from "./read-back";

/** The words the harness shows; a harness has no catalog of its own. */
const TITLE = "Fix the flaky test";
const ASK = "What should Lervo do?";
const REPLY = "Reply";

/** The agent at work on the working line. */
const AT_WORK = [
  {
    agentId: "agt_harness",
    name: "Ada",
    lead: true,
    needsYou: false,
    retrying: false,
    activity: "Thinking",
    startedAtMs: null,
  },
];

/** The reply card, on glass in the dock, whose field takes typing as the real one does. */
function ReplyCard() {
  const [text, setText] = useState("");
  return (
    <InputCard surface="floating" layout="line" onSubmit={() => setText("")}>
      <InputField
        label={REPLY}
        placeholder={REPLY}
        value={text}
        onChange={setText}
        onSubmit={() => setText("")}
        size="body"
        rows={1}
        maxLines={8}
      />
    </InputCard>
  );
}

const nothing = () => undefined;

/** Tells the window where the reader stands, as the session's controller does. */
const standsAtLiveEnd = (live: boolean) =>
  useConversationStore.setState(({ window }) => ({ window: applyReaderAtLiveEnd(window, live) }));

/** Every item of the conversation shown, as the session host's index keeps them. */
let index: readonly ConversationItem[] = [];

/** Answers the newest page of `index`, the one page a jump reads. */
const readIndex: ReadPage = () =>
  Promise.resolve({
    kind: "conversation.page",
    requestId: "req_harness",
    sessionId: "ses_harness",
    items: index.slice(-PAGE_ITEMS),
    hasEarlier: index.length > PAGE_ITEMS,
    hasLater: false,
  });
const held = holdConversationStore();

/** Counts a message the person sent, as the reply card does; the conversation goes to its end. */
let countSend: () => void = nothing;

/** Answers every use of it with itself, and does nothing. */
const quiet: unknown = new Proxy(() => "", {
  get: (_target, key) => (key === "then" ? undefined : quiet),
  apply: () => "",
});

/** The moves the conversation recorded, for a driver to read. */
const moves: ViewMove[] = [];
/** Adapters that do nothing but keep those moves. */
const ADAPTERS = new Proxy(
  { viewMoves: { record: (move) => void moves.push(move) } } satisfies Partial<Adapters> as object,
  { get: (known, key) => (Reflect.get(known, key) as unknown) ?? quiet },
) as Adapters;

/**
 * A workspace's view: its header, and under it the conversation with the reply card, and the
 * working line above the card while an agent works.
 */
function Workspace(props: { working: boolean }) {
  const [sends, setSends] = useState(0);
  useEffect(() => {
    countSend = () => setSends((count) => count + 1);
  }, []);
  return (
    <MainView background="native">
      <PaneHeader title={TITLE} />
      <div className={pane.pane}>
        <ToolLinesProvider conversation={CONVERSATION}>
          <Conversation
            onLoadEarlier={loadEarlier}
            onRetryEarlier={nothing}
            onLoadLater={nothing}
            onLiveEnd={standsAtLiveEnd}
            sends={sends}
            onJumpToLatest={() => readLatest(readIndex, held)}
            dock={() => (
              <>
                {props.working ? (
                  <div className={pane.working} data-working-line="">
                    <StatusLine agents={AT_WORK} background={null} pause={null} />
                  </div>
                ) : null}
                <ReplyCard />
              </>
            )}
          />
        </ToolLinesProvider>
      </div>
    </MainView>
  );
}

/** How often the pane has asked for the page before the one it opened with. */
let earlierAsked = 0;

/** A source that only counts the earlier pages asked of it. */
const SOURCE = new Proxy({} as ConversationSource, {
  get: (_target, key) =>
    key === "loadEarlier"
      ? () => {
          earlierAsked += 1;
          return Promise.resolve();
        }
      : quiet,
});

/** A workspace's view in the app's own pane, as a conversation opens in it. */
function Opening() {
  return (
    <MainView background="native">
      <PaneHeader title={TITLE} />
      <ConversationPane source={SOURCE} line={[]} continues={false} />
    </MainView>
  );
}

/** The start screen's view, which holds no conversation. */
function Start() {
  return (
    <MainView background="none">
      <div className={frame.titlebar} />
      <p style={{ margin: "auto" }}>{ASK}</p>
    </MainView>
  );
}

/** The conversation the tool lines belong to; one object, so its opened lines persist. */
const CONVERSATION = {};

await withMessages("conversation", () => Promise.resolve());
const intl = createIntl({ locale: defaultLocale, messages: messagesFor(defaultLocale) });
startMotionsOnTheirFrame(document);
const root = createRoot(document.getElementById("root")!);
document.documentElement.dataset.material = "opaque";

/** The window of a conversation of `messages` items, ending with `ending` when given. */
const windowOf = (messages: number, ending?: Ending) => ({
  items: [...itemsOf(messages), ...(ending === undefined ? [] : endingOf(ending, messages))],
  hasEarlier: false,
  hasLater: false,
});

/**
 * Shows the start screen, or a conversation of `messages` items, in `theme`, as choosing a
 * workspace in the sidebar would: a change of view crosses as the app's does. With `ending`, the
 * conversation ends with it while an agent works on the working line. With `later`, the
 * conversation shows with no items yet, and `deliver` brings them, as its first window arrives
 * from the session host after the view has opened.
 */
function show(
  view: "start" | number,
  theme: "light" | "dark",
  ending?: Ending,
  later = false,
): void {
  document.documentElement.dataset.theme = theme;
  useRoomStore.setState({ leadAgentId: null, members: {} });
  index = view === "start" ? [] : windowOf(view, ending).items;
  if (view !== "start")
    useConversationStore.setState({
      sessionId: `ses_${view}`,
      window: later ? windowOf(0) : windowOf(view, ending),
      arrived: new Set(),
      grownAt: {},
    });
  render(String(view), view === "start" ? <Start /> : <Workspace working={ending !== undefined} />);
}

/** Shows `content` as the main area's `view`, in the window's frame. */
function render(view: string, content: ReactNode): void {
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <AdaptersProvider adapters={ADAPTERS}>
          <FrameBox folded={false}>
            <nav className={frame.sidebar} />
            <main className={frame.content}>
              <ViewPresence view={view}>{content}</ViewPresence>
            </main>
          </FrameBox>
        </AdaptersProvider>
      </RawIntlProvider>,
    );
  });
}

/** Opens a conversation in the app's own pane, in `theme`; `deliver` brings its first window. */
function open(theme: "light" | "dark"): void {
  document.documentElement.dataset.theme = theme;
  earlierAsked = 0;
  useConversationStore.setState({ sessionId: null, window: windowOf(0), arrived: new Set() });
  render("opening", <Opening />);
}

/** Brings the items of a conversation `show` opened `later`, or `open` opened. */
function deliver(messages: number, ending?: Ending): void {
  flushSync(() =>
    useConversationStore.setState({
      sessionId: `ses_${messages}`,
      window: windowOf(messages, ending),
    }),
  );
}

/** Brings the newest page of a conversation `open` opened, which has earlier ones. */
function deliverPage(messages: number): void {
  const items = itemsOf(messages).slice(-PAGE_ITEMS);
  flushSync(() =>
    useConversationStore.setState({
      sessionId: `ses_${messages}`,
      window: { items, hasEarlier: true, hasLater: false },
    }),
  );
}

/** What arrives at the live end: a tool line, a whole reply, a message, or a reply still growing. */
export type Arrival = "tool" | "reply" | "message" | "growing";

/** Appends one item to the conversation, as the session host's live append does. */
function arrive(kind: Arrival, at: number): void {
  const base = { itemId: `live_${at}`, createdAtMs: at };
  const item: ConversationItem =
    kind === "tool"
      ? { ...base, kind: "tool_activity", state: "complete", tool: read(at) }
      : kind === "message"
        ? { ...base, kind: "user_message", state: "complete", text: words(at) }
        : {
            ...base,
            kind: "agent_message",
            state: kind === "growing" ? "streaming" : "complete",
            text: words(at),
          };
  index = [...index, item];
  const { window, arrived } = useConversationStore.getState();
  const next = appendLive(window, arrived, [item]);
  useConversationStore.setState({ window: next.window, arrived: next.arrived });
}

/**
 * Sends a message the person wrote. It arrives once the jump has gone to the end and just before
 * the list hears of that scroll, which the document hears first.
 */
function send(at: number): void {
  document.addEventListener("scroll", () => arrive("message", at), { capture: true, once: true });
  countSend();
}

/** Adds a sentence to the growing reply that arrived `at`, as a delta of the session host does. */
function grow(at: number): void {
  const itemId = `live_${at}`;
  useConversationStore.setState(({ window, grownAt }) => ({
    window: applyDelta(window, itemId, words(at)),
    grownAt: { ...grownAt, [itemId]: performance.now() },
  }));
}

/** The agent whose session leads the conversation, once others join it. */
const LEAD = "agt_lead";
/** Another agent of the conversation, whose session the room shows with the lead's. */
const MEMBER = { agentId: "agt_member", sessionId: "ses_member" };

/**
 * Brings a reply another agent of the conversation wrote `at`, which may be before the rows already
 * there: `roomView` orders every session's items by when they were made.
 */
function join(at: number): void {
  const reply: ConversationItem = {
    kind: "agent_message",
    itemId: `item_${at}`,
    createdAtMs: at,
    state: "complete",
    text: words(1),
  };
  const lane = { ...MEMBER, window: { items: [reply], hasEarlier: false, hasLater: false } };
  useRoomStore.setState({ members: { [MEMBER.sessionId]: lane } });
}

/**
 * Brings a page of each of `agents` other agents at once, their items between those already there.
 * The lead's items then name their speaker where it changes, as in a room.
 */
function joinPages(agents: number): void {
  const members = Array.from({ length: agents }, (_, at) => {
    const sessionId = `${MEMBER.sessionId}_${at}`;
    const items = itemsOf(PAGE_ITEMS).map((item) => ({ ...item, itemId: `${at}_${item.itemId}` }));
    const window = { items, hasEarlier: false, hasLater: false };
    return [sessionId, { agentId: `${MEMBER.agentId}_${at}`, sessionId, window }] as const;
  });
  useRoomStore.setState({ leadAgentId: LEAD, members: Object.fromEntries(members) });
}

/** Holds the conversation's first `messages` items, with later ones left to load when `hasLater`. */
function hold(messages: number, hasLater: boolean): void {
  useConversationStore.setState({ window: { ...windowOf(messages), hasLater } });
}

const asked = () => earlierAsked;

/** The moves recorded since the last call. */
const takeMoves = (): ViewMove[] => moves.splice(0);

const page = {
  readBack,
  readWhole,
  pagesRead,
  show,
  open,
  asked,
  deliver,
  deliverPage,
  arrive,
  send,
  grow,
  join,
  joinPages,
  hold,
  takeMoves,
};
(globalThis as { __mainArea?: typeof page }).__mainArea = page;
