// The main area harness's page (ADE motion, "Changing views"; ADE convention, "Testing"). It mounts
// the window's real height chain: the frame's grid, the main area, `ViewPresence`, `MainView`, the
// pane header, and the real virtualized conversation over the real store, with the reply card on
// glass in its dock. A driver shows a conversation of thousands of messages and reads whether the
// header, the list, and the reply card stay inside the window. Short fixtures cannot show a view
// that grows to its content's height: on 2026-12-05 ADE 0.22.1 did, in a long conversation only.
// It also ends a conversation with tool lines, a reply, or a notice while an agent works, so a
// driver reads the room above the working line under each, and brings items to its live end, so a
// driver follows how far each arrival moves the rows already there.
// `scripts/check-main-area.mjs` drives it in WebKit through `__mainArea`.
//
// It lives outside `src`, as the catalog does, and reaches the conversation's internals on
// purpose: the app's own bundle never includes it.
import type { ConversationItem } from "@lervo/session-host-contract";
import { useState } from "react";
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
import { useConversationStore } from "../../src/features/conversation/model/store";
import { applyDelta } from "../../src/features/conversation/model/window";
import { Conversation } from "../../src/features/conversation/view/Conversation";
import pane from "../../src/features/conversation/view/ConversationPane.module.css";
import { StatusLine } from "../../src/features/conversation/view/StatusLine";
import { ToolLinesProvider } from "../../src/features/conversation/view/ToolLinesProvider";
import { defaultLocale, messagesFor, withMessages } from "../../src/i18n/catalog";
import { type Adapters, AdaptersProvider } from "../../src/ports/context";
import type { ViewMove } from "../../src/ports/view-moves";
import { growJoined, join, RowReads, rowsTaken, useDrawCount } from "./joined-agent";

import { loadEarlier, showAgentsWork, standsAtLiveEnd } from "./agents-work";
import { answerIsHeld, saysAfterHold, showHeldAnswer } from "./held-answer";
import { failOpen, OpenFailurePlace } from "./pane-failure";
import { jumpToLatest, readRoomToItsEnd, showTeamRoom } from "./team-room";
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

/** A message's words, of a length that varies with its place, as a real conversation's do. */
function words(index: number): string {
  const sentence = `Message ${index} reads the logs and names what failed. `;
  return sentence.repeat(1 + (index % 7));
}

/** A tool line that read one file, named by its place. */
const read = (index: number) =>
  ({
    name: "Read",
    status: "succeeded",
    calls: 1,
    detail: { subject: { kind: "path", text: `file_${index}.ts` } },
  }) as const;

/** A conversation of `count` items: the owner's messages and the agent's replies in turn. */
function itemsOf(count: number): ConversationItem[] {
  return Array.from({ length: count }, (_, index) =>
    index % 2 === 0
      ? {
          kind: "user_message",
          itemId: `item_${index}`,
          createdAtMs: index,
          state: "complete",
          text: words(index),
        }
      : {
          kind: "agent_message",
          itemId: `item_${index}`,
          createdAtMs: index,
          state: "complete",
          text: words(index),
        },
  );
}

/**
 * What can end a conversation: tool lines, a reply after them (pli_ddb19275), a reply and the mark
 * where its turn ended, which shows nothing, and a notice that is over (Orin on #1394): the line
 * that turns wait, then its end, and a stop not saved yet, then the same line again, which the
 * first one says. Each pair runs in the order the core sends it, the later ending adding one item.
 */
export type Ending = "tools" | "reply" | "ended" | "waiting" | "waited" | "stopping" | "stopped";

/**
 * The last items of a conversation that ends with `ending`. An item keeps one id for one role in
 * every ending, as an item does in the app; an id that changed kind between endings kept the
 * virtualizer's measure of the earlier row and laid out a room the app never shows.
 */
function endingOf(ending: Ending, from: number): ConversationItem[] {
  const tool = (index: number): ConversationItem => ({
    kind: "tool_activity",
    itemId: `item_${index}`,
    createdAtMs: index,
    state: "complete",
    tool: read(index),
  });
  const notice = (role: string, at: number, code: string): ConversationItem => ({
    kind: "lervo_notice",
    itemId: `${role}_${from}`,
    createdAtMs: from + at,
    state: "complete",
    code,
    parameters: {},
  });
  const tools = [tool(from), tool(from + 1)];
  const reply: ConversationItem = {
    kind: "agent_message",
    itemId: `item_${from + 2}`,
    createdAtMs: from + 2,
    state: "complete",
    text: words(from + 2),
  };
  const waiting = [...tools, reply, notice("waiting", 3, "turns_waiting")];
  const stopping = [...tools, notice("stop", 2, "stop_unsaved"), reply];
  switch (ending) {
    case "tools":
      return tools;
    case "reply":
      return [...tools, reply];
    case "ended":
      return [...tools, reply, notice("ended", 3, "turn_ended")];
    case "waiting":
      return waiting;
    case "waited":
      return [...waiting, notice("waitingOver", 4, "turns_waiting_over")];
    case "stopping":
      return stopping;
    case "stopped":
      return [...stopping, notice("stopAgain", 3, "stop_unsaved")];
  }
}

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

/** The moves the conversation recorded, for a driver to read; the page has no other port. */
const moves: ViewMove[] = [];
const ADAPTERS = {
  viewMoves: { record: (move) => void moves.push(move) },
} satisfies Partial<Adapters> as unknown as Adapters;

/**
 * A workspace's view: its header, and under it the conversation with the reply card, and the
 * working line above the card while an agent works.
 */
function Workspace(props: { working: boolean }) {
  const queuedSince = useShownQueuedSince();
  useDrawCount();
  return (
    <MainView background="native">
      <PaneHeader title={TITLE} />
      <div className={pane.pane}>
        <RowReads />
        <OpenFailurePlace />
        <ToolLinesProvider conversation={CONVERSATION}>
          <Conversation
            onLoadEarlier={loadEarlier}
            onRetryEarlier={nothing}
            onLoadLater={nothing}
            onLiveEnd={standsAtLiveEnd}
            onJumpToLatest={jumpToLatest}
            queuedSince={queuedSince}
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
  if (view !== "start")
    useConversationStore.setState({
      sessionId: `ses_${view}`,
      window: later ? windowOf(0) : windowOf(view, ending),
      arrived: new Set(),
      grownAt: {},
    });
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <AdaptersProvider adapters={ADAPTERS}>
          <FrameBox folded={false}>
            <nav className={frame.sidebar} />
            <main className={frame.content}>
              <ViewPresence view={String(view)}>
                {view === "start" ? <Start /> : <Workspace working={ending !== undefined} />}
              </ViewPresence>
            </main>
          </FrameBox>
        </AdaptersProvider>
      </RawIntlProvider>,
    );
  });
}

/** Brings the items of a conversation `show` opened `later`. */
function deliver(messages: number, ending?: Ending): void {
  flushSync(() => useConversationStore.setState({ window: windowOf(messages, ending) }));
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
  const { window, arrived } = useConversationStore.getState();
  const next = appendLive(window, arrived, [item]);
  useConversationStore.setState({ window: next.window, arrived: next.arrived });
}

/** Adds `text` to the growing reply that arrived `at`, as a delta of the session host does. */
function grow(at: number, text = words(at)): void {
  const itemId = `live_${at}`;
  useConversationStore.setState(({ window, grownAt }) => ({
    window: applyDelta(window, itemId, text),
    grownAt: { ...grownAt, [itemId]: performance.now() },
  }));
}

/** The moves recorded since the last call. */
const takeMoves = (): ViewMove[] => moves.splice(0);

const page = {
  show,
  showAgentsWork,
  showTeamRoom,
  readRoomToItsEnd,
  failOpen,
  showWaitingReply,
  setStatuses,
  followRoomAnew,
  leadAnswers,
  showHeldAnswer,
  answerIsHeld,
  saysAfterHold,
  deliver,
  arrive,
  grow,
  join,
  growJoined,
  rowsTaken,
  takeMoves,
};
(globalThis as { __mainArea?: typeof page }).__mainArea = page;
