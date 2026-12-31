// The catalog's entries for text a place shows in a set way: a failure where it happened, and a
// path that truncates in the middle, and words, names, and lines that act.
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  InlineAlert,
  LineButton,
  LineCover,
  LineIconButton,
  Mention,
  MiddleTruncate,
  Text,
  TextButton,
} from "@lervo/ui";

import type { Entry } from "./entries";
import { WideBlockDemo } from "./WideBlockDemo";
import { WideTableDemo } from "./WideTableDemo";

const SHORT_LINES = ["pnpm test", "3 checks passed"];
const LONG_LINES = [
  "Checked 41 documents against the current sources of the repository. Nothing changed.",
  "3 checks passed",
];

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
          <InlineAlert size="note">worktree_locked: Lervo could not start the work.</InlineAlert>
        ),
      },
      {
        name: "Meta size",
        render: () => (
          <InlineAlert size="meta">session_ended: The reply did not reach the agent.</InlineAlert>
        ),
      },
      {
        name: "Caption size",
        render: () => (
          <InlineAlert size="caption">session_stop_timeout: The switch did not happen.</InlineAlert>
        ),
      },
    ],
  },
  {
    module: "Text",
    name: "Text",
    purpose:
      "Words a screen shows, in a type role and a text color, wherever the screen puts them.",
    use: [
      "Primary to act on, secondary to support it, tertiary for what no decision needs",
      "Attention for what waits on the person",
      "Without a type or a tone, words inside a line that keep the line's own",
    ],
    avoid: [
      "A failure, which an Inline alert shows",
      "A list section's name, which a Section heading shows",
      "An agent's Markdown",
    ],
    variants: [
      {
        name: "Title",
        render: () => (
          <Text as="p" type="title" tone="primary">
            Yuna
          </Text>
        ),
      },
      {
        name: "Body",
        render: () => (
          <Text as="p" type="body" tone="primary">
            Claude Opus
          </Text>
        ),
      },
      {
        name: "Note",
        render: () => (
          <Text as="p" type="note" tone="secondary">
            Product Owner
          </Text>
        ),
      },
      {
        name: "Meta",
        render: () => (
          <Text as="p" type="meta" tone="tertiary">
            3 questions answered
          </Text>
        ),
      },
      {
        name: "Attention inside a line",
        render: () => (
          <Text as="div" type="meta">
            <Text tone="attention">Yuna needs you</Text>
            <Text tone="tertiary">, Haru is working</Text>
          </Text>
        ),
      },
    ],
  },
  {
    module: "LineCover",
    name: "Line cover",
    purpose:
      "The press of a line whose parts keep their places whether or not it opens: it lies over the line and shows only the keyboard's ring.",
    use: ["A status line that opens a list and moves its own words"],
    avoid: ["A line that can hold its words in the button, which is a Line button"],
    variants: [false, true].map((expanded) => ({
      name: expanded ? "Open" : "Closed",
      render: () => (
        <Text as="div" type="meta">
          <div
            id={`line-cover-${String(expanded)}`}
            style={{ position: "relative", padding: "var(--space-4) var(--space-8)" }}
          >
            Juno and Orin are working
            <LineCover
              label="Juno and Orin are working. Show who"
              expanded={expanded}
              controls={`line-cover-${String(expanded)}`}
              onClick={() => undefined}
            />
          </div>
        </Text>
      ),
    })),
  },
  {
    module: "MiddleTruncate",
    name: "Middle truncation",
    purpose:
      "A path or identifier in one line: its folders shorten first, so the file's own name stays whole.",
    use: ["A file path in a tool line or a search hit"],
    avoid: ["Titles and labels, which truncate at their end", "Text from the person or an agent"],
    variants: [
      {
        name: "Narrow",
        render: () => (
          <div style={{ width: "var(--layout-menu-width)", fontFamily: "var(--font-family-mono)" }}>
            <MiddleTruncate text="apps/ade/src/features/conversation/view/BackgroundList/BackgroundList.module.css" />
          </div>
        ),
      },
    ],
  },
  {
    module: "WideBlock",
    name: "Wide block",
    purpose:
      "Lines that keep their own breaks and may run past their place: they scroll sideways, fade at a side that hides more, and then take the focus so the keys scroll them.",
    use: ["A tool's output", "A code block or a table in a message"],
    avoid: ["Running text, which wraps", "A list that scrolls up and down"],
    variants: [
      { name: "Fits", render: () => <WideBlockDemo lines={SHORT_LINES} /> },
      { name: "Hides more to the right", render: () => <WideBlockDemo lines={LONG_LINES} /> },
      {
        name: "Between its ends",
        render: () => <WideBlockDemo lines={LONG_LINES} at="middle" />,
      },
      { name: "At its end", render: () => <WideBlockDemo lines={LONG_LINES} at="end" /> },
      { name: "A table, with no fill", render: () => <WideTableDemo /> },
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
      {
        name: "Quiet, longer than its line",
        render: () => (
          <div style={{ width: "var(--layout-menu-width)" }}>
            <TextButton tone="quiet" shortens onClick={() => undefined}>
              Ship the motion catalog with every place that opens and closes
            </TextButton>
          </div>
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
  {
    module: "Mention",
    name: "Mention",
    purpose:
      "A team agent's @Name in running text, as a filled pill that wraps with the line, and opens a popover about it when there is more to say.",
    use: [
      "Named: a name with nothing to open, such as in the owner's message or in a field",
      "Backed: a name a work record backs, whose popover shows the work",
      "Unsent: a name no work record backs, with a dotted line under it, whose popover says it called nobody",
    ],
    avoid: ["Words that open a conversation, which are a link text button"],
    variants: [
      {
        name: "Backed",
        render: () => (
          <p>
            <Mention tone="backed" expanded={false} onPress={() => undefined}>
              @Bora
            </Mention>{" "}
            please review the fold.
          </p>
        ),
      },
      {
        name: "Backed, popover open",
        render: () => (
          <p>
            <Mention tone="backed" expanded onPress={() => undefined}>
              @Bora
            </Mention>{" "}
            please review the fold.
          </p>
        ),
      },
      {
        name: "Unsent",
        render: () => (
          <p>
            <Mention tone="unsent" expanded={false} onPress={() => undefined}>
              @Orin
            </Mention>{" "}
            can you check this?
          </p>
        ),
      },
      {
        name: "Named",
        render: () => (
          <p>
            <Mention tone="named">@Bora</Mention> please review the fold.
          </p>
        ),
      },
      {
        name: "Takes no room, found after its text was painted",
        render: () => (
          <p>
            <Mention tone="named" quiet>
              @Mira
            </Mention>
            ,{" "}
            <Mention tone="backed" quiet expanded={false} onPress={() => undefined}>
              @Bora
            </Mention>{" "}
            and{" "}
            <Mention tone="unsent" quiet expanded={false} onPress={() => undefined}>
              @Orin
            </Mention>{" "}
            please review the fold.
          </p>
        ),
      },
    ],
  },
  {
    module: "LineIconButton",
    name: "Line icon button",
    purpose:
      "One quiet icon at the end of a line of meta text that opens what it points to, in a round target that keeps the line's height.",
    use: ["Where a message from elsewhere came from, at the end of its meta line"],
    avoid: [
      "An action with its own place in a bar, which is a Button",
      "A line pressed as a whole, which is a line button",
    ],
    variants: [
      {
        name: "Closed",
        render: () => (
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "var(--space-4)",
              fontSize: "var(--type-meta-size)",
            }}
          >
            From Status line motion
            <LineIconButton
              label="Where this came from"
              icon={<ArrowUpRightIcon size="sm" />}
              expanded={false}
              onClick={() => undefined}
            />
          </span>
        ),
      },
      {
        name: "Open",
        render: () => (
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "var(--space-4)",
              fontSize: "var(--type-meta-size)",
            }}
          >
            From Status line motion
            <LineIconButton
              label="Where this came from"
              icon={<ArrowUpRightIcon size="sm" />}
              expanded
              onClick={() => undefined}
            />
          </span>
        ),
      },
    ],
  },
];
