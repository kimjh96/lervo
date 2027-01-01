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
import { type ReactNode, useState } from "react";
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
import "../../../src/app/global.css";
import "@lervo/ui/motion.css";
import { FrameBox } from "../../../src/app/FrameBox";
import { MainColumn } from "../../../src/app/MainColumn";
import { MainView } from "../../../src/app/MainView";
import { Sidebar } from "../../../src/app/Sidebar";
import { TitleBar } from "../../../src/app/TitleBar";
import { WaitingView } from "../../../src/app/WaitingView";
import { useRoomStore } from "../../../src/features/conversation/model/room-store";
import {
  holdConversationStore,
  useConversationStore,
} from "../../../src/features/conversation/model/store";
import { PAGE_ITEMS } from "../../../src/features/conversation/model/window";
import type { ConversationSource } from "../../../src/features/conversation/model/source";
import { Conversation } from "../../../src/features/conversation/view/Conversation";
import { ConversationPane } from "../../../src/features/conversation/view/ConversationPane";
import { PaneFrame } from "../../../src/features/conversation/view/PaneFrame";
import type { LineAgent } from "../../../src/features/conversation/model/working-line";
import { WorkingRow } from "../../../src/features/conversation/view/WorkingRow";
import { ToolLinesProvider } from "../../../src/features/conversation/view/ToolLinesProvider";
import { defaultLocale, messagesFor, withMessages } from "../../../src/i18n/catalog";
import {
  type Adapters,
  AdaptersProvider,
  type JumpShown,
  type LateLine,
  type ViewMove,
} from "../../../src/ports";
import { commandModifier } from "../../../src/platform/keyboard";

import { noPageScrolls } from "../page-scrolls";
import { showAgentsWork, standsAtLiveEnd } from "./agents-work";
import { type Ending, itemsOf, windowOf, words } from "./conversation-items";
import { loadEarlier } from "./earlier-pages";
import { growJoined, joinReplying, RowReads, rowsTaken, useDrawCount } from "./grown-text";
import {
  answerIsHeld,
  beginsAfterHold,
  heldPageLands,
  saysAfterHold,
  showAfterHold,
  showHeldAnswer,
  writesAfterHold,
} from "./held-answer";
import { awaitJoined, joinedAgents } from "./joined-agents";
import { joinedHistory } from "./joined-history";
import { lateParts } from "./late-parts";
import { grownAbove } from "./grown-above";
import { held, indexHolds, liveArrivals, readIndex, useSends } from "./live-arrivals";
import { OUTBOX, ownMessage } from "./own-message";
import { failChange, failOpen, OpenFailurePlace } from "./pane-failure";
import { landPage, pagesRead, readBack, readWhole } from "./read-back";
import { startedSession } from "./started-session";
import { jumpToLatest, readRoomToItsEnd, showTeamRoom } from "./team-room";
import { ToldConversation, toldConversation } from "./told-conversation";
import {
  followRoomAnew,
  leadAnswers,
  setStatuses,
  showWaitingReply,
  useShownQueuedSince,
} from "./waiting-reply";

/** The words the harness shows; a harness has no catalog of its own. */
const TITLE = "Fix the flaky test";
const ASK = "What should Lervo do?";
const REPLY = "Reply";

/** The agent at work on the working line. */
const AT_WORK: LineAgent[] = [
  {
    agentId: "agt_harness",
    name: "Ada",
    lead: true,
    state: "working",
    retrying: false,
    activity: "Thinking",
    startedAtMs: null,
    tasks: [],
    unconfirmed: false,
    waits: [],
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

/** Answers every use of it with itself, and does nothing. */
const quiet: unknown = new Proxy(() => "", {
  get: (_target, key) => (key === "then" ? undefined : quiet),
  apply: () => "",
});

/** The moves the conversation recorded, for a driver to read. */
const moves: ViewMove[] = [];
/** The times it recorded "Jump to latest" showing. */
const jumps: JumpShown[] = [];
/** The late lines it recorded, for a driver to read. */
const lateLines: LateLine[] = [];
/** Answers as `quiet` does, but gives each of `names`, which a view follows, a way to end it. */
const followed = (...names: readonly string[]) =>
  new Proxy(Object.fromEntries(names.map((name) => [name, () => nothing])), {
    get: (known, key) => (Reflect.get(known, key) as unknown) ?? quiet,
  });

/** Adapters that do nothing but keep those three, and keep no scroll. */
const ADAPTERS = new Proxy(
  {
    viewMoves: {
      record: (move) => void moves.push(move),
      jumpShown: (shown) => void jumps.push(shown),
    },
    pageScrolls: noPageScrolls,
    lateLines: { record: (late) => void lateLines.push(...late) },
    drafts: followed("watch") as unknown as Adapters["drafts"],
    files: followed("watchDrags") as unknown as Adapters["files"],
  } satisfies Partial<Adapters> as object,
  { get: (known, key) => (Reflect.get(known, key) as unknown) ?? quiet },
) as Adapters;

/**
 * A workspace's view: its header, and under it the conversation with the reply card, and the
 * working line above the card while an agent works.
 */
function Workspace(props: { working: boolean }) {
  const sends = useSends();
  const queuedSince = useShownQueuedSince();
  useDrawCount();
  return (
    <MainView background="native">
      <PaneHeader title={TITLE} />
      <PaneFrame>
        <RowReads />
        <OpenFailurePlace />
        <ToolLinesProvider conversation={CONVERSATION}>
          <Conversation
            onLoadEarlier={loadEarlier}
            onRetryEarlier={nothing}
            onLoadLater={nothing}
            onLiveEnd={standsAtLiveEnd}
            sends={sends}
            outbox={OUTBOX}
            onJumpToLatest={() => jumpToLatest(readIndex, held)}
            queuedSince={queuedSince}
            dock={() => (
              <>
                {props.working ? <WorkingRow line={AT_WORK} paused={null} live /> : null}
                <ReplyCard />
              </>
            )}
          />
        </ToolLinesProvider>
      </PaneFrame>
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

/** A source that also takes the store as it opens, as a conversation of the app does. */
const TAKES_STORE = new Proxy(SOURCE, {
  get: (source, key) =>
    key === "open"
      ? () => {
          holdConversationStore().set({ sessionId: null, window: windowOf(0), arrived: new Set() });
          return Promise.resolve();
        }
      : (Reflect.get(source, key) as unknown),
});

/** A workspace's view in the app's own pane, as a conversation opens in it. */
function Opening(props: { source: ConversationSource }) {
  return (
    <MainView background="native">
      <PaneHeader title={TITLE} />
      <ConversationPane source={props.source} line={[]} continues={false} />
    </MainView>
  );
}

/** The start screen's view, which holds no conversation. */
function Start() {
  return (
    <MainView background="none">
      <TitleBar />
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
  useRoomStore.setState({ leadAgentId: null, members: {}, opening: new Set() });
  indexHolds(view === "start" ? [] : windowOf(view, ending).items);
  if (view !== "start")
    useConversationStore.setState({
      sessionId: `ses_${view}`,
      window: later ? windowOf(0) : windowOf(view, ending),
      arrived: new Set(),
      grownAt: {},
    });
  render(String(view), view === "start" ? <Start /> : <Workspace working={ending !== undefined} />);
}

/**
 * Opens the conversation shown anew, with every item it holds now. None of them comes live once the
 * rows that arrived have entered.
 */
function reopen(): void {
  render("reopened", <Workspace working={false} />);
}

/** Shows `content` as the main area's `view`, in the window's frame. */
function render(view: string, content: ReactNode): void {
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <AdaptersProvider value={ADAPTERS}>
          <FrameBox>
            <Sidebar folded={false} />
            <MainColumn>
              <ViewPresence view={view} firstArrives waiting={<WaitingView />}>
                {content}
              </ViewPresence>
            </MainColumn>
          </FrameBox>
        </AdaptersProvider>
      </RawIntlProvider>,
    );
  });
}

/**
 * Opens a conversation in the app's own pane, in `theme`; `deliver` brings its first window. With
 * `joined`, that many agents had joined it, whose pages `joinPages` brings.
 */
function open(theme: "light" | "dark", joined = 0): void {
  document.documentElement.dataset.theme = theme;
  earlierAsked = 0;
  awaitJoined(joined);
  useConversationStore.setState({ sessionId: null, window: windowOf(0), arrived: new Set() });
  render("opening", <Opening source={SOURCE} />);
}

/**
 * Changes to the conversation `view` in the app's own pane, in `theme`, as choosing it in the
 * sidebar would: the store holds the conversation left until this one opens. `deliver` brings its
 * first window.
 */
function change(view: string, theme: "light" | "dark"): void {
  document.documentElement.dataset.theme = theme;
  render(view, <Opening source={TAKES_STORE} />);
}

/** Changes to the app's own view of the conversation `view` of `messages`, whose host `tell` speaks for. */
function changeToTold(view: string, theme: "light" | "dark", messages: number): void {
  document.documentElement.dataset.theme = theme;
  useRoomStore.setState({ leadAgentId: null, members: {}, opening: new Set() });
  toldConversation.agentIs(view, "idle");
  render(view, <ToldConversation view={view} messages={messages} adapters={ADAPTERS} />);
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

/** Repeats the reply still growing, as an attach does before the newest page is read. */
function repeatGrowing(): void {
  const reply: ConversationItem = {
    kind: "agent_message",
    itemId: "item_growing",
    createdAtMs: 1,
    state: "streaming",
    text: words(1),
  };
  const window = { items: [reply], hasEarlier: false, hasLater: false };
  flushSync(() => useConversationStore.setState({ window }));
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

/** Holds the conversation's first `messages` items, with later ones left to load when `hasLater`. */
function hold(messages: number, hasLater: boolean): void {
  useConversationStore.setState({ window: { ...windowOf(messages), hasLater } });
}

const asked = () => earlierAsked;

/** The moves recorded since the last call. */
const takeMoves = (): ViewMove[] => moves.splice(0);
/** The times "Jump to latest" showed since the last call. */
const takeJumps = (): JumpShown[] => jumps.splice(0);
/** The late lines recorded since the last call. */
const takeLateLines = (): LateLine[] => lateLines.splice(0);

const page = {
  ...lateParts,
  landPage,
  readBack,
  readWhole,
  pagesRead,
  show,
  reopen,
  showAgentsWork,
  showTeamRoom,
  readRoomToItsEnd,
  failOpen,
  failChange,
  showWaitingReply,
  setStatuses,
  followRoomAnew,
  leadAnswers,
  showHeldAnswer,
  writesAfterHold,
  answerIsHeld,
  beginsAfterHold,
  heldPageLands,
  showAfterHold,
  saysAfterHold,
  open,
  change,
  changeToTold,
  ...toldConversation,
  asked,
  deliver,
  deliverPage,
  repeatGrowing,
  ...liveArrivals,
  ...joinedAgents,
  ...ownMessage,
  ...joinedHistory,
  ...startedSession,
  ...grownAbove,
  joinReplying,
  growJoined,
  rowsTaken,
  hold,
  takeMoves,
  takeJumps,
  takeLateLines,
  commandModifier,
};
(globalThis as { __mainArea?: typeof page }).__mainArea = page;
