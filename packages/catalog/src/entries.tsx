// The catalog's entries: every shared component in every variant and state, with its usage. It
// is the owner's review surface and the source of the site's live examples (ADE design system,
// "Components"). A new component or variant joins here before it ships.
import type { ReactNode } from "react";
import {
  ArrowUpIcon,
  ChevronDownIcon,
  Kbd,
  LervoMark,
  ListRow,
  Mark,
  MarkButton,
  MarkCount,
  PaneHeader,
  PlusIcon,
  SectionHeading,
  StatusDot,
  StopIcon,
  TrashIcon,
} from "@lervo/ui";

import { controlEntries } from "./entries-controls";
import { feedbackEntries } from "./entries-feedback";
import { menuEntries } from "./entries-menus";
import { sheetEntries } from "./entries-sheets";
import { textEntries } from "./entries-text";
import { FailedImageDemo } from "./FailedImageDemo";
import { ImageButtonDemo } from "./ImageButtonDemo";
import { MovingRowsDemo } from "./MovingRowsDemo";
import { ScrollEdgesDemo } from "./ScrollEdgesDemo";

import { AttachmentTrayDemo } from "./AttachmentTrayDemo";
import { CardDemo } from "./CardDemo";
import { FileChipDemo } from "./FileChipDemo";
import { FolderChipDemo } from "./FolderChipDemo";
import { ImageViewerDemo } from "./ImageViewerDemo";
import { SegmentedDemo } from "./SegmentedDemo";

export interface Variant {
  readonly name: string;
  readonly render: () => ReactNode;
}

export interface Entry {
  /** The component's module in `@lervo/ui`, by its file's name: `Button` for `Button/Button.tsx`. */
  readonly module: string;
  /** The components this one is used with, each in a folder of its own, that its variants show. */
  readonly parts?: readonly string[];
  readonly name: string;
  readonly purpose: string;
  readonly use: readonly string[];
  readonly avoid: readonly string[];
  readonly variants: readonly Variant[];
}

export const entries: readonly Entry[] = [
  {
    module: "InputCard",
    parts: ["InputField"],
    name: "Input card",
    purpose:
      "A text field and its actions on one raised card; Enter submits, Shift+Enter breaks a line.",
    use: [
      "The instruction of new work (input, stacked)",
      "A reply over a conversation (floating, one line at rest, open while writing)",
    ],
    avoid: ["Short single-value fields", "Forms with several fields"],
    variants: [
      { name: "Input, stacked", render: () => <CardDemo surface="input" layout="stacked" /> },
      { name: "Floating, growing", render: () => <CardDemo surface="floating" layout="growing" /> },
      {
        name: "Files dragged over the window",
        render: () => <CardDemo surface="floating" layout="growing" dropHint="Drop to attach" />,
      },
    ],
  },
  {
    module: "AttachmentTray",
    name: "Attachment tray",
    purpose:
      "What waits in an input card to go with its text, on one row above the field: image thumbnails that open at full size, then file chips of the same height; each has a remove button on hover and focus.",
    use: ["Images and files pasted or dropped into the reply card or the instruction of new work"],
    avoid: ["Images and files already sent, which show in their message bubble"],
    variants: [{ name: "Images and files", render: () => <AttachmentTrayDemo /> }],
  },
  {
    module: "FileChip",
    name: "File chip",
    purpose:
      "A file attached by path: a type badge, its name, and a quiet line under it; it shows the file in Finder, and a missing file is faint and does not open.",
    use: [
      "Files waiting in an attachment tray (tray)",
      "Files a sent message named (message)",
      "Folders a removal left (message)",
    ],
    avoid: ["Images, which show as themselves", "Links and commands"],
    variants: [
      { name: "Tray", render: () => <FileChipDemo size="tray" /> },
      { name: "Message", render: () => <FileChipDemo size="message" /> },
      { name: "Folder", render: () => <FolderChipDemo /> },
      { name: "Moved or deleted", render: () => <FileChipDemo size="message" missing /> },
    ],
  },
  {
    module: "ImageViewer",
    name: "Image viewer",
    purpose:
      "One image at full size over the dimmed window; Escape or a click outside closes it, and the arrow keys move between images.",
    use: ["Opening an image from a message bubble or an image tray"],
    avoid: ["Content other than images", "Choices the person must make"],
    variants: [{ name: "Two images", render: () => <ImageViewerDemo /> }],
  },
  {
    module: "ListRow",
    parts: ["RowLeading"],
    name: "List row",
    purpose:
      "A row of a navigation list, with an optional icon before and a status or shortcut after.",
    use: ["Workspaces and other places the person moves between"],
    avoid: ["Actions that change data", "Rows that need more than one line"],
    variants: [
      {
        name: "States",
        render: () => (
          <div style={{ width: "var(--layout-sidebar-width)" }}>
            <ListRow
              current
              label="New work"
              leading={<PlusIcon size="md" />}
              trailing={<Kbd>⌘N</Kbd>}
              onClick={() => undefined}
            />
            <ListRow current={false} label="Fix the flaky test" onClick={() => undefined} />
            <ListRow
              current={false}
              label="Review the release"
              trailing={<StatusDot label="Needs you" />}
              onClick={() => undefined}
            />
            <ListRow current={false} label="Tidy the docs" onClick={() => undefined} />
          </div>
        ),
      },
      { name: "Moving a row", render: () => <MovingRowsDemo /> },
      { name: "Scroll edges", render: () => <ScrollEdgesDemo /> },
    ],
  },
  ...controlEntries,
  {
    module: "Kbd",
    name: "Shortcut label",
    purpose: "The keyboard shortcut of the action it sits beside.",
    use: ["Beside an action that has a shortcut"],
    avoid: ["Explaining shortcuts in prose", "Decoration without a working shortcut"],
    variants: [{ name: "Default", render: () => <Kbd>⌘N</Kbd> }],
  },
  ...menuEntries,
  ...sheetEntries,
  {
    module: "Mark",
    name: "Identity mark",
    purpose: "A project's or an agent's logo, or its first letter on a color chosen by its ID.",
    use: ["Beside the name of a project or an agent, which carries the accessible name"],
    avoid: ["Standing alone without the name", "Status or decoration"],
    variants: [
      {
        name: "First letter, list",
        render: () => <Mark id="prj_lervo" name="lervo" src={null} size="sm" />,
      },
      {
        name: "First letter, switcher",
        render: () => <Mark id="prj_argo" name="Argo" src={null} size="md" />,
      },
      { name: "Hangul", render: () => <Mark id="prj_todo" name="할 일 앱" src={null} size="md" /> },
      {
        name: "Agent",
        render: () => <Mark id="agt_elio" name="Elio" src={null} size="md" shape="round" />,
      },
    ],
  },
  {
    module: "MarkButton",
    name: "Mark button",
    purpose:
      "A project's or an agent's mark that changes its image when pressed: the mark is the whole button, and a press leaves the image as it is.",
    use: [
      "The mark at the head of an agent's profile, which opens the menu that changes its image",
    ],
    avoid: ["A mark beside a name in a list, which opens nothing", "An action with words"],
    variants: [
      {
        name: "Agent",
        render: () => (
          <MarkButton label="Change Elio's image" onClick={() => undefined}>
            <Mark id="agt_elio" name="Elio" src={null} size="md" shape="round" />
          </MarkButton>
        ),
      },
    ],
  },
  {
    module: "ImageButton",
    name: "Image button",
    purpose:
      "An image that opens at full size when pressed: it brightens under the pointer and while held, and holds its place with a quiet fill until the image is read.",
    use: [
      "An image a message carries, in its own shape or as a square tile",
      "A thumbnail waiting in an input card's tray",
    ],
    avoid: ["A project's or an agent's mark (mark button)", "A picture that opens nothing"],
    variants: [
      { name: "In a message", render: () => <ImageButtonDemo kind="lone" /> },
      { name: "Tiles", render: () => <ImageButtonDemo kind="tiles" /> },
      { name: "Being read", render: () => <ImageButtonDemo kind="reading" /> },
      { name: "Being prepared", render: () => <ImageButtonDemo kind="preparing" /> },
    ],
  },
  {
    module: "FailedImage",
    name: "Failed image",
    purpose:
      "Stands where an image that failed to show would be: its code, what happened in words, and what can be done about it.",
    use: [
      "An image of a message that could not be saved or read, in its own place",
      "An action only when it can succeed",
    ],
    avoid: ["An image nobody expects here, which a quiet tile stands for", "A failure of text"],
    variants: [
      { name: "In a message", render: () => <FailedImageDemo kind="lone" /> },
      { name: "Tile", render: () => <FailedImageDemo kind="tile" /> },
      { name: "With an action", render: () => <FailedImageDemo kind="action" /> },
    ],
  },
  {
    module: "MarkCount",
    name: "Mark count",
    purpose: "How many members a group of small round marks stands for beyond the marks it shows.",
    use: ["The last place of a group of agents' marks that has more agents than places"],
    avoid: ["Counting anything but a mark group's members", "Standing alone without the group"],
    variants: [
      { name: "A few more", render: () => <MarkCount>+2</MarkCount> },
      { name: "Past nine", render: () => <MarkCount>9+</MarkCount> },
    ],
  },
  ...textEntries,
  ...feedbackEntries,
  {
    module: "PaneHeader",
    name: "Pane header",
    purpose: "The main area's title bar, which also moves the window.",
    use: ["The top of the start-free main area: a workspace or the work being started"],
    avoid: ["Section titles inside a pane"],
    variants: [
      {
        name: "With controls",
        render: () => (
          // The header takes its width from its view, as the main area gives it.
          <div style={{ width: "var(--layout-panel-width)" }}>
            <PaneHeader title="Fix the flaky test">
              <SegmentedDemo />
            </PaneHeader>
          </div>
        ),
      },
    ],
  },
  {
    module: "SectionHeading",
    name: "Section heading",
    purpose: "The heading of a sidebar section, with an optional quiet plus that adds to it.",
    use: ["Agents and Conversations in the sidebar"],
    avoid: ["The main area's title, which is the pane header", "More than one action"],
    variants: [
      {
        name: "With and without adding",
        render: () => (
          <div style={{ width: "var(--layout-sidebar-width)" }}>
            <SectionHeading
              label="Agents"
              add={{ label: "Hire an Agent", onClick: () => undefined }}
            />
            <SectionHeading label="Conversations" />
          </div>
        ),
      },
    ],
  },
  {
    module: "icons",
    name: "Icons",
    purpose: "Icons on a 24 px grid with 2 px round strokes, in the current text color.",
    use: ["Size sm beside caption text, md in rows, lg in buttons"],
    avoid: ["Emoji", "An icon-only control without an accessible name"],
    variants: [
      {
        name: "Sizes",
        render: () => (
          <span style={{ display: "inline-flex", gap: "var(--space-12)", alignItems: "center" }}>
            <ChevronDownIcon size="sm" />
            <PlusIcon size="md" />
            <ArrowUpIcon size="lg" />
            <StopIcon size="lg" />
            <TrashIcon size="md" />
          </span>
        ),
      },
    ],
  },
  {
    module: "LervoMark",
    name: "Lervo mark",
    purpose:
      "The stepped-bar mark in full color, as the launch view draws it, at the logo size tokens.",
    use: ["Welcome at size.logo.welcome above the first run", "Launch at size.logo.launch"],
    avoid: ["Recoloring the first two bars", "Glass, blur, or a shadow on the mark"],
    variants: [
      { name: "Welcome", render: () => <LervoMark size="welcome" /> },
      { name: "Launch", render: () => <LervoMark size="launch" /> },
    ],
  },
];
