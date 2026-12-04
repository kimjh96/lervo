// The catalog's entries for menus and suggestions: lists that hang from a control or the caret and
// stay in the window.
import { LongMenuDemo, PopoverMenuDemo, SuggestionListDemo } from "./demos";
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
];
