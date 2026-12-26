// The items of the conversations the main area harness shows, and what can end one.
import type { ConversationItem } from "@lervo/session-host-contract";

/** A message's words, of a length that varies with its place, as a real conversation's do. */
export function words(index: number): string {
  const sentence = `Message ${index} reads the logs and names what failed. `;
  return sentence.repeat(1 + (index % 7));
}

/** A tool line that read one file, named by its place. */
export const read = (index: number) =>
  ({
    name: "Read",
    status: "succeeded",
    calls: 1,
    detail: { subject: { kind: "path", text: `file_${index}.ts` } },
  }) as const;

/** A tool line that ran one command, named by its place, and opens to the whole of it. */
export const ran = (index: number) =>
  ({
    name: "Bash",
    status: "succeeded",
    calls: 1,
    detail: {
      subject: {
        kind: "command",
        text: `pnpm exec vitest run --maxWorkers=3 test/file_${index}.ts`,
      },
    },
  }) as const;

/** A conversation of `count` items: the owner's messages and the agent's replies in turn. */
export function itemsOf(count: number): ConversationItem[] {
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

/** Lines of code in each reply of a history. */
const CODE_LINES = 16;

/**
 * A history of `count` items as agents write it: a message, tool lines, and a reply that shows code.
 * Lines of code are drawn closer together than the lines of prose a height estimate counts, so a page
 * of them is shorter than the room it is first given. With `closing`, each reply is that text alone.
 */
export function historyOf(count: number, closing?: string): ConversationItem[] {
  const code = Array.from({ length: CODE_LINES }, (_, line) => `const step${line} = await run();`);
  const shown = ["```ts", ...code, "```"].join("\n");
  return Array.from({ length: count }, (_, index): ConversationItem => {
    const base = { itemId: `past_${index}`, createdAtMs: index, state: "complete" } as const;
    if (index % 5 === 0) return { ...base, kind: "user_message", text: words(index) };
    if (index % 5 !== 4) return { ...base, kind: "tool_activity", tool: read(index) };
    const text = closing ?? `${words(index)}\n\n${shown}`;
    return { ...base, kind: "agent_message", text };
  });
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
export function endingOf(ending: Ending, from: number): ConversationItem[] {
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

/** The window of a conversation of `messages` items, ending with `ending` when given. */
export const windowOf = (messages: number, ending?: Ending) => ({
  items: [...itemsOf(messages), ...(ending === undefined ? [] : endingOf(ending, messages))],
  hasEarlier: false,
  hasLater: false,
});
