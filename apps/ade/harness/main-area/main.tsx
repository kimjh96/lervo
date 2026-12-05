// The main area harness's page (ADE motion, "Changing views"; ADE convention, "Testing"). It mounts
// the window's real height chain: the frame's grid, the main area, `ViewPresence`, `MainView`, the
// pane header, and the real virtualized conversation over the real store, with the reply card on
// glass in its dock. A driver shows a conversation of thousands of messages and reads whether the
// header, the list, and the reply card stay inside the window. Short fixtures cannot show a view
// that grows to its content's height: on 2026-12-05 ADE 0.22.1 did, in a long conversation only.
// `scripts/check-main-area.mjs` drives it in WebKit through `__mainArea`.
//
// It lives outside `src`, as the catalog does, and reaches the conversation's internals on
// purpose: the app's own bundle never includes it.
import type { ConversationItem } from "@lervo/session-host-contract";
import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { createIntl, RawIntlProvider } from "react-intl";

import "../../src/ui/base.css";
import "../../src/app/global.css";
import "../../src/ui/motion.css";
import frame from "../../src/app/Frame.module.css";
import { MainView } from "../../src/app/MainView";
import { useConversationStore } from "../../src/features/conversation/model/store";
import { Conversation } from "../../src/features/conversation/view/Conversation";
import pane from "../../src/features/conversation/view/ConversationPane.module.css";
import { ToolLinesProvider } from "../../src/features/conversation/view/ToolLinesProvider";
import { defaultLocale, messagesFor, withMessages } from "../../src/i18n/catalog";
import { InputCard, InputField } from "../../src/ui/InputCard";
import { PaneHeader } from "../../src/ui/PaneHeader";
import { ViewPresence } from "../../src/ui/ViewPresence";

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

/** The reply card, on glass in the dock, whose field takes typing as the real one does. */
function ReplyCard() {
  const [text, setText] = useState("");
  return (
    <InputCard surface="floating" layout="inline" onSubmit={() => setText("")}>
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

/** A workspace's view: its header, and under it the conversation with the reply card. */
function Workspace() {
  return (
    <MainView background="native">
      <PaneHeader title={TITLE} />
      <div className={pane.pane}>
        <ToolLinesProvider conversation={CONVERSATION}>
          <Conversation
            onLoadEarlier={nothing}
            onLoadLater={nothing}
            onJumpToLatest={nothing}
            dock={() => <ReplyCard />}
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
 * workspace in the sidebar would: a change of view crosses as the app's does.
 */
function show(view: "start" | number, theme: "light" | "dark"): void {
  document.documentElement.dataset.theme = theme;
  if (view !== "start")
    useConversationStore.setState({
      sessionId: `ses_${view}`,
      window: { items: itemsOf(view), hasEarlier: false, hasLater: false },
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
              {view === "start" ? <Start /> : <Workspace />}
            </ViewPresence>
          </main>
        </div>
      </RawIntlProvider>,
    );
  });
}

(globalThis as { __mainArea?: { show: typeof show } }).__mainArea = { show };
