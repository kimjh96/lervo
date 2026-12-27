// The catalog's entries for menus and suggestions: lists that hang from a control or the caret and
// stay in the window.
import { LongMenuDemo } from "./LongMenuDemo/LongMenuDemo";
import { PopoverMenuDemo } from "./PopoverMenuDemo/PopoverMenuDemo";
import { SuggestionListDemo } from "./SuggestionListDemo/SuggestionListDemo";
import { FloatingCardDemo } from "./FloatingCardDemo/FloatingCardDemo";
import { PopoverDemo } from "./PopoverDemo/PopoverDemo";
import { PopoverScrollDemo } from "./PopoverScrollDemo/PopoverScrollDemo";
import type { Entry } from "./entries";

export const menuEntries: readonly Entry[] = [
  {
    module: "PopoverMenu",
    name: "Menu",
    purpose: "A short list of named actions, hung below the control that opened it.",
    use: ["A control whose actions open the interface's own windows, such as Add Project"],
    avoid: ["A project's context menu, which is the system's", "More than about seven items"],
    variants: [
      { name: "Add Project", render: () => <PopoverMenuDemo /> },
      { name: "Hire, every role", render: () => <LongMenuDemo /> },
    ],
  },
  {
    module: "SuggestionList",
    name: "Suggestions",
    purpose:
      "What the person is typing can become, such as the agents an @ mentions, hung above the caret while the field keeps the focus.",
    use: ["Completing a token typed in a field, where typing narrows the list"],
    avoid: ["Actions, which a menu names", "Choices that do not depend on what is typed"],
    variants: [
      {
        name: "Mention",
        render: () => <SuggestionListDemo />,
      },
    ],
  },
  {
    module: "Popover",
    name: "Popover",
    purpose:
      "A small glass surface that hangs from what opened it, inside the window, placed before its first frame; Escape or a press outside closes it.",
    use: [
      "What a mention or a message's origin says when pressed or hovered",
      "The lists that open from the working line, hung above it",
    ],
    avoid: [
      "Named actions, which a menu holds",
      "Anything that needs its own window, which a sheet holds",
    ],
    variants: [
      { name: "Below its opener", render: () => <PopoverDemo /> },
      { name: "Above its opener", render: () => <PopoverDemo side="above" /> },
    ],
  },
  {
    module: "PopoverScroll",
    name: "Popover scroll",
    purpose:
      "The lists a popover holds, which scroll inside its glass once they are longer than an overlay may be, and then take the focus so the keys scroll them.",
    use: ["The lists above the working line"],
    avoid: ["A menu's rows, which the menu scrolls itself", "Short text in a popover"],
    variants: [
      { name: "Short", render: () => <PopoverScrollDemo rows={3} /> },
      { name: "Longer than an overlay", render: () => <PopoverScrollDemo rows={60} /> },
    ],
  },
  {
    module: "FloatingCard",
    name: "Floating card",
    purpose:
      "A card that floats over the conversation on the floating-card glass, with its own shadow and no edge.",
    use: ["The question card docked above the reply card"],
    avoid: [
      "A card on the window, which its fill and a faint inset edge set apart",
      "Menus and popovers",
    ],
    variants: [{ name: "Question", render: () => <FloatingCardDemo /> }],
  },
];
