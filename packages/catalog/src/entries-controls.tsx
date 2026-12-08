// The catalog's entries for the controls a person presses or chooses with: buttons, chips, and
// the controls that choose one of a few things.
import {
  ArrowUpIcon,
  Button,
  CheckIcon,
  ChevronDownIcon,
  Chip,
  FloatingButton,
  IconButton,
  StopIcon,
  TrashIcon,
} from "@lervo/ui";

import { SegmentedDemo, SelectDemo } from "./demos";
import type { Entry } from "./entries";

export const controlEntries: readonly Entry[] = [
  {
    module: "Button",
    name: "Button",
    purpose:
      "A secondary action in a bar: quiet text or a quiet icon, or an answer on the secondary fill.",
    use: [
      "A header control, such as removing the workspace, as a quiet icon with a name",
      "The answers to a question in a bar: the action on the secondary fill, the safe answer quiet and focused",
    ],
    avoid: [
      "The one primary action of an input card, which is an icon button",
      "The failure color for an action that deletes something",
    ],
    variants: [
      {
        name: "Quiet icon",
        render: () => (
          <Button variant="quiet" label="Remove workspace" onClick={() => undefined}>
            <TrashIcon size="md" />
          </Button>
        ),
      },
      {
        name: "Question answers",
        render: () => (
          <span style={{ display: "inline-flex", gap: "var(--space-6)" }}>
            <Button variant="secondary" onClick={() => undefined}>
              Remove
            </Button>
            <Button variant="quiet" onClick={() => undefined}>
              Cancel
            </Button>
          </span>
        ),
      },
      {
        name: "Disabled",
        render: () => (
          <Button variant="secondary" disabled onClick={() => undefined}>
            Remove
          </Button>
        ),
      },
      {
        name: "Small, inside a line",
        render: () => (
          <Button variant="secondary" size="sm" onClick={() => undefined}>
            Restart
          </Button>
        ),
      },
      {
        name: "A card's row, where the last one sends",
        render: () => (
          <div style={{ display: "flex", gap: "var(--space-6)" }}>
            <Button variant="quiet" row onClick={() => undefined}>
              Back
            </Button>
            <Button variant="primary" row onClick={() => undefined}>
              Send
            </Button>
          </div>
        ),
      },
    ],
  },
  {
    module: "Chip",
    name: "Chip",
    purpose:
      "A round-ended control for one of a few things: an asker's tab, a question's step, or the participants a menu chooses.",
    use: [
      "Tabs or steps that show one of several things in place",
      "A chooser whose menu hangs under it",
    ],
    avoid: ["An action that does something, which is a button", "Words inside a line"],
    variants: [
      {
        name: "Tabs, one shown",
        render: () => (
          <div style={{ display: "flex", gap: "var(--space-4)" }} role="tablist">
            <Chip size="md" role="tab" selected tabIndex={0} onClick={() => undefined}>
              Yuna
            </Chip>
            <Chip size="md" role="tab" selected={false} tabIndex={-1} onClick={() => undefined}>
              Orin
            </Chip>
          </div>
        ),
      },
      {
        name: "Steps, one answered and one shown",
        render: () => (
          <div style={{ display: "flex", gap: "var(--space-4)" }}>
            <Chip size="sm" done onClick={() => undefined}>
              <CheckIcon size="sm" />
              Scope
            </Chip>
            <Chip size="sm" current onClick={() => undefined}>
              Timing
            </Chip>
            <Chip size="sm" onClick={() => undefined}>
              Owner
            </Chip>
          </div>
        ),
      },
      {
        name: "A chooser whose menu is open",
        render: () => (
          <Chip size="md" trailingIcon expanded onClick={() => undefined}>
            Yuna, Orin
            <ChevronDownIcon size="sm" />
          </Chip>
        ),
      },
    ],
  },
  {
    module: "FloatingButton",
    name: "Floating button",
    purpose: "A small pill that floats over content on glass and fades in when it appears.",
    use: ["A way back to where the content continues, such as Jump to latest"],
    avoid: ["Primary actions", "Anything that must stay on screen"],
    variants: [
      {
        name: "Default",
        render: () => <FloatingButton onClick={() => undefined}>Jump to latest</FloatingButton>,
      },
    ],
  },
  {
    module: "IconButton",
    name: "Icon button",
    purpose: "The one action of an input card, such as send, shown as an icon with a name.",
    use: ["The primary action inside an input card", "A control whose icon is understood at once"],
    avoid: [
      "A second primary action on the same surface",
      "An action that needs words to be understood",
    ],
    variants: [
      {
        name: "Primary",
        render: () => <IconButton label="Send" icon={<ArrowUpIcon size="lg" />} />,
      },
      {
        name: "Disabled",
        render: () => <IconButton label="Send" icon={<ArrowUpIcon size="lg" />} disabled />,
      },
      {
        name: "Stop, while the agent works",
        render: () => <IconButton label="Stop" icon={<StopIcon size="lg" />} />,
      },
    ],
  },
  {
    module: "Select",
    name: "Select chip",
    purpose: "A compact native chooser inside a card's action bar.",
    use: [
      "Choosing among a few known options without leaving the card",
      "Showing an option that exists but cannot be chosen now, disabled, with the reason in its text",
    ],
    avoid: ["A form field that needs a visible label", "More than a short list of options"],
    variants: [{ name: "Default", render: () => <SelectDemo /> }],
  },
  {
    module: "SegmentedControl",
    name: "Segmented control",
    purpose: "A choice between a few views of the same thing.",
    use: ["Switching how one object is shown, such as a list or a grid of the same items"],
    avoid: ["Navigation between different objects", "More than three options"],
    variants: [
      { name: "Default", render: () => <SegmentedDemo /> },
      { name: "Disabled while switching", render: () => <SegmentedDemo disabled /> },
    ],
  },
];
