// The layout harness's long conversation, read back through its earlier pages (ADE motion,
// "Following the stream"; pli_8ba71878, pli_293eb314). It mounts the real `Conversation` over the
// real store with the newest page of a conversation eight pages long, of replies, messages, and tool
// lines of many heights, and loads each earlier page and each turn's summary a moment after the list
// asks, as the session host and the core answer. Eight pages pass the window's bound, so reading
// back drops the newest pages, and an agent keeps working at the live end the whole time: its reply
// grows by a few words each frame, as the session host streams it, and its items keep arriving.
// `scripts/layout-earlier.mjs` scrolls up through the pages and reads, in every frame, whether the
// row the reader holds moved by anything but the scroll.
import type { ConversationItem, TurnSummary } from "@lervo/session-host-contract";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { type IntlShape, RawIntlProvider } from "react-intl";

import { useConversationStore } from "../../src/features/conversation/model/store";
import {
  applyAppended,
  applyDelta,
  applyPage,
  PAGE_ITEMS,
} from "../../src/features/conversation/model/window";
import { Conversation } from "../../src/features/conversation/view/Conversation";
import { ToolLinesProvider } from "../../src/features/conversation/view/ToolLinesProvider";
import { TurnSummariesProvider } from "../../src/features/conversation/view/TurnSummariesProvider";

const PAGES = 8;
/** How long the session host takes to answer a page. */
const ANSWER_MS = 40;

const sentence = "The change reads the limit from the configuration and keeps the old default.";

/** The conversation's `position`th item: a mix of heights, the same on every run. */
function item(position: number): ConversationItem {
  const id = String(position);
  const kind = position % 7;
  if (kind === 0)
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

/** An ordinary turn's summary, which shows as the line under the turn's last item. */
const SUMMARY: TurnSummary = {
  given: { documents: 0 },
  searched: { documents: 0, paths: [] },
  cited: 0,
  outcome: { repositoryChanged: false, completion: "allowed" },
};

/**
 * Answers a turn's summary a moment after its line asks, as the core does: the line mounts empty
 * and opens its space when the answer comes, often while its row stands above the view.
 */
const summarize = () =>
  new Promise<TurnSummary>((answer) => setTimeout(() => answer(SUMMARY), ANSWER_MS));

/** Loads the page before the window's first item, a moment later, as the controller does. */
function loadEarlier(): void {
  const state = useConversationStore.getState();
  const first = state.window.items[0];
  if (!state.window.hasEarlier || state.loadingEarlier || first === undefined) return;
  useConversationStore.setState({ loadingEarlier: true });
  const start = Number(first.itemId.slice(1));
  setTimeout(() => {
    const from = Math.max(0, start - PAGE_ITEMS);
    useConversationStore.setState({
      window: applyPage(
        useConversationStore.getState().window,
        { items: range(from, start), hasEarlier: from > 0, hasLater: false },
        "before",
      ),
      loadingEarlier: false,
    });
  }, ANSWER_MS);
}

/** How often the working agent's reply grows, the session host's delta pace. */
const STREAM_MS = 50;
/** How many of those deltas pass before the working agent's next item arrives. */
const DELTAS_PER_ITEM = 20;

/**
 * Keeps an agent working at the live end, as the controller applies it: each delta extends its
 * reply, and every `DELTAS_PER_ITEM` deltas a new reply starts after it. Returns the delta, so a
 * check can deliver one in the same moment the reader turns the wheel.
 */
function work(from: number): () => void {
  let next = from;
  let deltas = 0;
  const streaming = (position: number): ConversationItem => ({
    kind: "agent_message",
    itemId: `a${String(position)}`,
    createdAtMs: position,
    state: "streaming",
    text: "",
  });
  const arrive = () => {
    const { window } = useConversationStore.getState();
    useConversationStore.setState({ window: applyAppended(window, [streaming(next)]) });
  };
  arrive();
  const delta = () => {
    const { window } = useConversationStore.getState();
    deltas += 1;
    useConversationStore.setState({
      window: applyDelta(
        window,
        `a${String(next)}`,
        deltas % 4 === 0 ? `${sentence}\n\n` : "The limit ",
      ),
      grownAt: { [`a${String(next)}`]: performance.now() },
    });
    if (deltas % DELTAS_PER_ITEM === 0) {
      next += 1;
      arrive();
    }
  };
  setInterval(delta, STREAM_MS);
  return delta;
}

/**
 * Shows the conversation's newest page at its live end, the window's full height, and returns the
 * working agent's next delta.
 */
export function earlier(root: Root, intl: IntlShape): () => void {
  const total = PAGES * PAGE_ITEMS;
  useConversationStore.setState({
    sessionId: "ses_earlier",
    window: { items: range(total - PAGE_ITEMS, total), hasEarlier: true, hasLater: false },
    arrived: new Set(),
    grownAt: {},
    loadingEarlier: false,
  });
  const delta = work(total);
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <ToolLinesProvider conversation={LINES}>
          <TurnSummariesProvider conversation={LINES} summarize={summarize}>
            <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
              <Conversation
                onLoadEarlier={loadEarlier}
                onLoadLater={nothing}
                onJumpToLatest={nothing}
                dock={() => null}
              />
            </div>
          </TurnSummariesProvider>
        </ToolLinesProvider>
      </RawIntlProvider>,
    );
  });
  return delta;
}
