// The catalog's entries for text a place shows in a set way: a failure where it happened, and a
// path that truncates in the middle.
import type { Entry } from "./entries";
import { InlineAlert } from "../src/ui/InlineAlert";
import { MiddleTruncate } from "../src/ui/MiddleTruncate";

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
];
