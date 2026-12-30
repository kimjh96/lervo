// A turn whose answer a hook held (ADR-0985): the agent answers, a hook holds the turn, and the
// agent works on and speaks before the turn ends. The words after the answer stand behind one line,
// so the answer stays the turn's last full message.
import { ANSWER_HELD, type ConversationItem, TURN_ENDED } from "@lervo/session-host-contract";
import { flushSync } from "react-dom";

import { appendLive, growLive } from "../../../src/features/conversation/model/live-append";
import { useConversationStore } from "../../../src/features/conversation/model/store";

/** The turn's items are created after every item a harness conversation holds. */
const CREATED_AFTER = 50_000;

const at = (place: number) => ({ createdAtMs: CREATED_AFTER + place, state: "complete" as const });
const says = (place: number, itemId: string, text: string): ConversationItem => ({
  ...at(place),
  itemId,
  kind: "agent_message",
  text,
});
const mark = (place: number, itemId: string, code: string): ConversationItem => ({
  ...at(place),
  itemId,
  kind: "lervo_notice",
  code,
  parameters: {},
});
const ran = (place: number, itemId: string, text: string): ConversationItem => ({
  ...at(place),
  itemId,
  kind: "tool_activity",
  tool: {
    name: "Bash",
    status: "succeeded",
    calls: 1,
    detail: { subject: { kind: "command", text } },
  },
});

const ANSWER =
  "The flaky test is fixed. It read the clock before the server had answered, so a slow run " +
  "failed.\n\n- The test now waits for the answer itself.\n- 40 runs in a row passed.";

/** The turn up to its held answer. */
const HELD: readonly ConversationItem[] = [
  { ...at(0), itemId: "held_ask", kind: "user_message", text: "Fix the flaky test." },
  ran(1, "held_test", "pnpm vitest run clock.test.ts"),
  says(2, "held_answer", ANSWER),
  mark(3, "held_mark", ANSWER_HELD),
];

/** What the agent did and said after the hold, until its turn ended. */
const AFTER: readonly ConversationItem[] = [
  ran(4, "held_record", "lervo work list"),
  says(5, "held_first", "Next I read the record this fix belongs to."),
  ran(6, "held_close", "lervo work done"),
  says(7, "held_second", "The record is closed, and nothing else is open."),
  mark(8, "held_end", TURN_ENDED),
];

const append = (items: ConversationItem[]): void =>
  flushSync(() => {
    const { window, arrived } = useConversationStore.getState();
    const next = appendLive(window, arrived, items);
    useConversationStore.setState({ window: next.window, arrived: next.arrived });
  });

/** Puts the ended turn at the conversation's end, as history shows it. */
export function showHeldAnswer(): void {
  flushSync(() =>
    useConversationStore.setState(({ window }) => ({
      sessionId: "ses_held",
      window: { ...window, items: [...window.items, ...HELD, ...AFTER] },
      arrived: new Set(),
      grownAt: {},
    })),
  );
}

/**
 * Shows a window that starts after the hold, whose answer and mark lie on an earlier page. Its first
 * item is a call: the list keeps the first row of such a window as context and does not show it.
 */
export function showAfterHold(): void {
  flushSync(() =>
    useConversationStore.setState(({ window }) => ({
      sessionId: "ses_held_page",
      window: { ...window, items: [...AFTER], hasEarlier: true },
      arrived: new Set(),
      grownAt: {},
    })),
  );
}

/** Lands the earlier page, which holds the answer and its mark. */
export function heldPageLands(): void {
  flushSync(() =>
    useConversationStore.setState(({ window }) => ({
      window: {
        ...window,
        items: [...HELD, ...window.items],
        hasEarlier: false,
      },
    })),
  );
}

/** Appends the turn up to its held answer, as it arrives live. */
export const answerIsHeld = (): void => append([...HELD]);

/** Appends the next message after the hold, as it arrives live. */
export const saysAfterHold = (place: number, itemId: string, text: string): void =>
  append([says(HELD.length + place, itemId, text)]);

/** Opens the next message after the hold, which the agent has written nothing of yet. */
export const beginsAfterHold = (place: number, itemId: string): void =>
  append([
    {
      itemId,
      createdAtMs: CREATED_AFTER + HELD.length + place,
      kind: "agent_message",
      state: "streaming",
      text: "",
    },
  ]);

/** Adds `text` to the message being written, as a delta of the session host does. */
export function writesAfterHold(itemId: string, text: string): void {
  flushSync(() =>
    useConversationStore.setState(({ window, arrived, grownAt }) => {
      const next = growLive(window, arrived, new Map([[itemId, text]]), true);
      return {
        window: next.window,
        arrived: next.arrived,
        grownAt: { ...grownAt, [itemId]: performance.now() },
      };
    }),
  );
}
