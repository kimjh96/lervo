// The catalog's entries for text a place shows in a set way: a failure where it happened, and a
// path that truncates in the middle, and words and lines that act.
import { ChevronDownIcon, InlineAlert, LineButton, MiddleTruncate, TextButton } from "@lervo/ui";

import type { Entry } from "./entries";

export const textEntries: readonly Entry[] = [
  {
    module: "InlineAlert",
    name: "Inline alert",
    purpose: "A failure shown where it happened, with its code.",
    use: ["A request or stage that failed in this place", "Always with the protocol code"],
    avoid: ["Warnings that need no action", "Success messages"],
    variants: [
      {
        name: "Note size",
        render: () => (
          <InlineAlert size="note">Lervo could not start the work (worktree_locked).</InlineAlert>
        ),
      },
      {
        name: "Meta size",
        render: () => (
          <InlineAlert size="meta">The reply did not reach the agent (session_ended).</InlineAlert>
        ),
      },
      {
        name: "Caption size",
        render: () => (
          <InlineAlert size="caption">
            The switch did not happen (session_stop_timeout).
          </InlineAlert>
        ),
      },
    ],
  },
  {
    module: "MiddleTruncate",
    name: "Middle truncation",
    purpose:
      "A path or identifier in one line: its folders shorten first, so the file's own name stays whole.",
    use: ["A file path in a tool line, a search hit, or a turn summary"],
    avoid: ["Titles and labels, which truncate at their end", "Text from the person or an agent"],
    variants: [
      {
        name: "Narrow",
        render: () => (
          <div style={{ width: "var(--layout-menu-width)", fontFamily: "var(--font-family-mono)" }}>
            <MiddleTruncate text="apps/ade/src/features/conversation/view/TurnSummaryLine.module.css" />
          </div>
        ),
      },
    ],
  },
  {
    module: "TextButton",
    name: "Text button",
    purpose:
      "Words that act inside a line or a sentence, in the line's own font, with no box of their own.",
    use: [
      "Link: a conversation or an answer a sentence names, which it opens",
      "Quiet: words that go somewhere, such as a title's parent or a waiting question",
    ],
    avoid: [
      "An action that stands on its own, which is a Button",
      "A line that folds open, which is a disclosure line",
    ],
    variants: [
      {
        name: "Link",
        render: () => (
          <p>
            Started by Bora in{" "}
            <TextButton tone="link" onClick={() => undefined}>
              Status line motion
            </TextButton>
            .
          </p>
        ),
      },
      {
        name: "Link, target not known yet",
        render: () => (
          <p>
            Started by Bora in{" "}
            <TextButton tone="link" disabled onClick={() => undefined}>
              Status line motion
            </TextButton>
            .
          </p>
        ),
      },
      {
        name: "Quiet",
        render: () => (
          <TextButton tone="quiet" onClick={() => undefined}>
            Ship the motion catalog
          </TextButton>
        ),
      },
    ],
  },
  {
    module: "LineButton",
    name: "Line button",
    purpose:
      "A line pressed as a whole, such as a turn summary or a notice that opens to more. It reads as text; what it holds lays out its parts.",
    use: [
      "Hover room: a quiet line whose words stay where text would, such as a turn summary",
      "Flush: a line whose surface answers the pointer, such as a tinted notice",
    ],
    avoid: ["Words inside a sentence, which are a text button", "An action that stands on its own"],
    variants: [
      {
        name: "Hover room, as wide as its words",
        render: () => (
          <div style={{ display: "grid", fontSize: "var(--type-meta-size)" }}>
            <LineButton room="hover" width="content" expanded={false} onClick={() => undefined}>
              <ChevronDownIcon size="sm" />
              <span>3 files · 2 tests · 41 s</span>
            </LineButton>
          </div>
        ),
      },
      {
        name: "Flush, filling its row",
        render: () => (
          <div style={{ display: "grid", fontSize: "var(--type-meta-size)" }}>
            <LineButton room="flush" width="line" ring="outset" onClick={() => undefined}>
              <span style={{ padding: "var(--space-6) 0" }}>Lervo updated</span>
            </LineButton>
          </div>
        ),
      },
    ],
  },
];
