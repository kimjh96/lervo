// The layout harness's finished conversation (ADE motion, "Disclosure"). It mounts the real
// `Conversation`, its virtualized list and its follow guard, over the real store, with replies and
// tool lines enough to scroll, so `scripts/layout-following.mjs` can open a tool line at the live
// end or in the middle and read where the line stands in every frame its space moves, add a
// reply at the end while a line's space moves, and stream a reply in place across the reader's
// middle (`scripts/layout-held-below.mjs`).
import type { ConversationItem } from "@lervo/session-host-contract";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { type IntlShape, RawIntlProvider } from "react-intl";

import { useConversationStore } from "../../src/features/conversation/model/store";
import { Conversation } from "../../src/features/conversation/view/Conversation";
import { ToolLinesProvider } from "../../src/features/conversation/view/ToolLinesProvider";

const STEPS = 24;

/** One user message, then a reply and an edit with a twelve-line diff for each step. */
function items(): ConversationItem[] {
  const shown: ConversationItem[] = [
    {
      kind: "user_message",
      itemId: "u",
      createdAtMs: 0,
      state: "complete",
      text: "Fix the login limit",
    },
  ];
  for (let index = 0; index < STEPS; index += 1)
    shown.push(
      {
        kind: "agent_message",
        itemId: `a${String(index)}`,
        createdAtMs: index * 2 + 1,
        state: "complete",
        text: `Step ${String(index + 1)}: reading the next file and changing what it needs.`,
      },
      {
        kind: "tool_activity",
        itemId: `t${String(index)}`,
        createdAtMs: index * 2 + 2,
        state: "complete",
        tool: {
          name: "Edit",
          status: "succeeded",
          calls: 1,
          detail: {
            subject: { kind: "path", text: `src/login-${String(index)}.ts` },
            counts: { added: 6, removed: 5 },
            preview: {
              format: "diff",
              lines: [
                "@@ -3,5 +3,6 @@",
                ...Array.from(
                  { length: 5 },
                  (_, line) => `-export const maximum${String(line)} = 64;`,
                ),
                ...Array.from(
                  { length: 6 },
                  (_, line) => `+export const maximum${String(line)} = 1024;`,
                ),
              ],
              omittedLines: 0,
              omittedAt: 0,
            },
          },
        },
      },
    );
  return shown;
}

const LINES = {};
const nothing = () => undefined;

/** Shows the finished conversation at its live end, the window's full height. */
export function following(root: Root, intl: IntlShape): void {
  useConversationStore.setState({
    sessionId: "ses_following",
    window: { items: items(), hasEarlier: false, hasLater: false },
    arrived: new Set(),
    grownAt: {},
  });
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <ToolLinesProvider conversation={LINES}>
          <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
            <Conversation
              onLoadEarlier={nothing}
              onRetryEarlier={nothing}
              onLoadLater={nothing}
              onLiveEnd={nothing}
              onJumpToLatest={() => Promise.resolve(true)}
              dock={() => null}
            />
          </div>
        </ToolLinesProvider>
      </RawIntlProvider>,
    );
  });
}

/** Adds a reply at the conversation's end, as a live turn would while a line opens or closes. */
export function followingAppend(): void {
  const { window } = useConversationStore.getState();
  const index = window.items.length;
  useConversationStore.setState({
    window: {
      ...window,
      items: [
        ...window.items,
        {
          kind: "agent_message",
          itemId: `late${String(index)}`,
          createdAtMs: index * 2,
          state: "complete",
          // Taller than a line's details, so the end it adds outgrows the space a line gives back.
          text: Array.from(
            { length: 16 },
            (_, line) => `Line ${String(line + 1)} of a reply that arrived while a line moved.`,
          ).join("\n\n"),
        },
      ],
    },
  });
}

/**
 * Lengthens the reply `itemId` in place, as a reply that streams on or an edited message would,
 * so `scripts/layout-following.mjs` can grow a row between the view's top and its middle.
 */
export function followingGrow(itemId: string): void {
  const { window } = useConversationStore.getState();
  useConversationStore.setState({
    window: {
      ...window,
      items: window.items.map((item) =>
        item.itemId === itemId && item.kind === "agent_message"
          ? {
              ...item,
              text: `${item.text}\n\n${Array.from(
                { length: 6 },
                (_, line) => `Line ${String(line + 1)} the reply added in place.`,
              ).join("\n\n")}`,
            }
          : item,
      ),
    },
  });
}

/**
 * Streams one more line into the reply `itemId` in place, as an agent's reply that streams while
 * the reader reads back, with the moment it arrived, so `scripts/layout-held-below.mjs` can carry
 * a streaming row across the view's middle while it grows.
 */
export function followingStream(itemId: string): void {
  const { window, grownAt } = useConversationStore.getState();
  useConversationStore.setState({
    window: {
      ...window,
      items: window.items.map((item) =>
        item.itemId === itemId && item.kind === "agent_message"
          ? {
              ...item,
              state: "streaming",
              text: `${item.text}\n\nAnother line the reply streamed in place.`,
            }
          : item,
      ),
    },
    grownAt: { ...grownAt, [itemId]: performance.now() },
  });
}
