// The main area harness's page (ADE motion, "Changing views"; ADE convention, "Testing"). It mounts
// the window's real height chain: the frame's grid, the main area, `ViewPresence`, `MainView`, the
// pane header, and the real virtualized conversation over the real store, with the reply card on
// glass in its dock. A driver shows a conversation of thousands of messages and reads whether the
// header, the list, and the reply card stay inside the window. Short fixtures cannot show a view
// that grows to its content's height: on 2026-12-05 ADE 0.22.1 did, in a long conversation only.
// It also ends a conversation with tool lines or with a reply while an agent works, so a driver
// reads the room above the working line under each.
// `scripts/check-main-area.mjs` drives it in WebKit through `__mainArea`.
//
// It lives outside `src`, as the catalog does, and reaches the conversation's internals on
// purpose: the app's own bundle never includes it.
import type { ConversationItem } from "@lervo/session-host-contract";
import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { createIntl, RawIntlProvider } from "react-intl";

import { InputCard, InputField, PaneHeader, ViewPresence } from "@lervo/ui";
import "../../src/app/global.css";
import "@lervo/ui/motion.css";
import frame from "../../src/app/Frame.module.css";
import { MainView } from "../../src/app/MainView";
import { useConversationStore } from "../../src/features/conversation/model/store";
import { Conversation } from "../../src/features/conversation/view/Conversation";
import pane from "../../src/features/conversation/view/ConversationPane.module.css";
import { StatusLine } from "../../src/features/conversation/view/StatusLine";
import { ToolLinesProvider } from "../../src/features/conversation/view/ToolLinesProvider";
import { defaultLocale, messagesFor, withMessages } from "../../src/i18n/catalog";

/** The words the harness shows; a harness has no catalog of its own. */
const TITLE = "Fix the flaky test";
const ASK = "What should Lervo do?";
const REPLY = "Reply";

/** A message's words, of a length that varies with its place, as a real conversation's do. */
function words(index: number): string {
  const sentence = `Message ${index} reads the logs and names what failed. `;
  return sentence.repeat(1 + (index % 7));
}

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
 * What can end a conversation: tool lines, a reply after them (pli_ddb19275), or a reply and the
 * mark where its turn ended, which shows nothing (Orin on #1394).
 */
export type Ending = "tools" | "reply" | "ended";

/** The last items of a conversation that ends with `ending`. */
function endingOf(ending: Ending, from: number): ConversationItem[] {
  const tool = (index: number): ConversationItem => ({
    kind: "tool_activity",
    itemId: `item_${index}`,
    createdAtMs: index,
    state: "complete",
    tool: {
      name: "Read",
      status: "succeeded",
      calls: 1,
      detail: { subject: { kind: "path", text: `file_${index}.ts` } },
    },
  });
  const tools = [tool(from), tool(from + 1)];
  if (ending === "tools") return tools;
  const reply: ConversationItem = {
    kind: "agent_message",
    itemId: `item_${from + 2}`,
    createdAtMs: from + 2,
    state: "complete",
    text: words(from + 2),
  };
  if (ending === "reply") return [...tools, reply];
  return [
    ...tools,
    reply,
    {
      kind: "lervo_notice",
      itemId: `item_${from + 3}`,
      createdAtMs: from + 3,
      state: "complete",
      code: "turn_ended",
      parameters: {},
    },
  ];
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

/**
 * A workspace's view: its header, and under it the conversation with the reply card, and the
 * working line above the card while an agent works.
 */
function Workspace(props: { working: boolean }) {
  return (
    <MainView background="native">
      <PaneHeader title={TITLE} />
      <div className={pane.pane}>
        <ToolLinesProvider conversation={CONVERSATION}>
          <Conversation
            onLoadEarlier={nothing}
            onLoadLater={nothing}
            onJumpToLatest={nothing}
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
const root = createRoot(document.getElementById("root")!);
document.documentElement.dataset.material = "opaque";

/**
 * Shows the start screen, or a conversation of `messages` items, in `theme`, as choosing a
 * workspace in the sidebar would: a change of view crosses as the app's does. With `ending`, the
 * conversation ends with it while an agent works on the working line.
 */
function show(view: "start" | number, theme: "light" | "dark", ending?: Ending): void {
  document.documentElement.dataset.theme = theme;
  if (view !== "start")
    useConversationStore.setState({
      sessionId: `ses_${view}`,
      window: {
        items: [...itemsOf(view), ...(ending === undefined ? [] : endingOf(ending, view))],
        hasEarlier: false,
        hasLater: false,
      },
      arrived: new Set(),
      grownAt: {},
    });
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <div className={frame.frame}>
          <nav className={frame.sidebar} />
          <main className={frame.content}>
            <ViewPresence view={String(view)}>
              {view === "start" ? <Start /> : <Workspace working={ending !== undefined} />}
            </ViewPresence>
          </main>
        </div>
      </RawIntlProvider>,
    );
  });
}

(globalThis as { __mainArea?: { show: typeof show } }).__mainArea = { show };
