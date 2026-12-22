// One row of every shape whose height the conversation estimates before it draws it.
import type { ConversationItem } from "@lervo/session-host-contract";

import { read } from "./conversation-items";

const lines = (count: number, line: (at: number) => string) =>
  Array.from({ length: count }, (_, at) => line(at)).join("\n");

/** Replies by the shape they are named for. */
const REPLIES: Readonly<Record<string, string>> = {
  "one line": "The index stores items in fixed segments.",
  "two paragraphs": "It read the logs.\n\nIt named what failed. ".concat(
    "Then it ran again. ".repeat(8),
  ),
  "Korean text": "작업공간을 다시 열면 기록은 움직임 없이 그대로 나타납니다. ".repeat(3),
  list: lines(6, (at) => `- **Step ${at}** reads \`file_${at}.ts\``),
  table: `| Step | Tool |\n|---|---|\n${lines(6, (at) => `| ${at} | Read |`)}`,
  headings: "# What it read\n\nThe logs.\n\n## What it found\nOne failure.",
  "list in a list": "- It read these:\n  - the logs\n  - the index\n- Then it stopped.",
  "words that break inside":
    "It checked the left-to-right read-only follow-up of `src/view/list.ts`. ".repeat(4),
  "bold and code across lines":
    "It opened **every segment of the index** with `readSegment(at)`. ".repeat(5),
  "table wider than the list": `| File | What it holds |\n|---|---|\n${lines(3, (at) => `| \`src/view/list-${at}.ts\` | ${"The rows that the list keeps mounted. ".repeat(4)}|`)}`,
  code: `It runs this:\n\n\`\`\`ts\n${lines(24, (at) => `const step${at} = run();`)}\n\`\`\``,
};

/**
 * How many short words the owner's messages near the end of their first line hold. Each is one word
 * longer than the last, so in either window some end just short of the bubble's edge and some just
 * past it: a bubble estimated narrower than it is drawn counts a line too many for one of them.
 */
const EDGE_WORDS = { from: 30, count: 26 };

/** What a row of these shows, apart from what names it. */
type Shown =
  | { readonly kind: "user_message" | "agent_message"; readonly text: string }
  | { readonly kind: "tool_activity"; readonly tool: ReturnType<typeof read> };

/** The conversation of every shape, and what each of its rows is, in order. */
export function shapes(): {
  readonly names: readonly string[];
  readonly items: ConversationItem[];
} {
  const names: string[] = [];
  const items: ConversationItem[] = [];
  const add = (name: string, shown: Shown) => {
    names.push(name);
    const base = { itemId: `shape_${items.length}`, createdAtMs: items.length } as const;
    items.push({ ...base, state: "complete", ...shown });
  };
  add("first message", { kind: "user_message", text: "Read the logs." });
  for (const [name, text] of Object.entries(REPLIES)) add(name, { kind: "agent_message", text });
  add("message of two lines", { kind: "user_message", text: "Read them.\nThen stop." });
  for (let at = 0; at < EDGE_WORDS.count; at += 1) {
    const count = EDGE_WORDS.from + at;
    add(`message of ${count} short words`, { kind: "user_message", text: "it ".repeat(count) });
  }
  add("tool line", { kind: "tool_activity", tool: read(1) });
  add("tool line in a run", { kind: "tool_activity", tool: read(2) });
  add("reply after a run", { kind: "agent_message", text: "Done." });
  return { names, items };
}
