// The catalog's entries for how the interface shows status, waiting, and change.
import {
  DisclosureCaret,
  FailureLine,
  FoldMark,
  LineDot,
  Mark,
  StatusDot,
  StatusRing,
  TextButton,
  Waiting,
  WorkingLine,
} from "@lervo/ui";

import type { Entry } from "./entries";
import { PresenceDemo } from "./PresenceDemo/PresenceDemo";
import { RisePresenceDemo } from "./RisePresenceDemo/RisePresenceDemo";
import { ViewPresenceDemo } from "./ViewPresenceDemo/ViewPresenceDemo";

export const feedbackEntries: readonly Entry[] = [
  {
    module: "StatusDot",
    name: "Needs-you dot",
    purpose: "A row that needs the person, with a text equivalent. It stays still.",
    use: ["A conversation or project waiting for the person; nothing else shows a dot"],
    avoid: ["Work in progress: use Status ring", "Decoration"],
    variants: [
      { name: "Needs you", render: () => <StatusDot label="Needs you" /> },
      {
        name: "Beside words that say it",
        render: () => (
          <TextButton tone="quiet" onClick={() => undefined}>
            <StatusDot label={null} />3 questions · Answer below
          </TextButton>
        ),
      },
    ],
  },
  {
    module: "StatusRing",
    name: "Status ring",
    purpose:
      "A thin ring around an agent's mark: blue and breathing while it works, amber and still while it needs the person.",
    use: ["An agent's mark in the sidebar"],
    avoid: ["Conversations and projects, which have no mark status: use Working label or the dot"],
    variants: [
      {
        name: "Working",
        render: () => (
          <StatusRing tone="working" label="Working">
            <Mark id="agt_catalog_1" name="Elio" src={null} size="sm" shape="round" />
          </StatusRing>
        ),
      },
      {
        name: "Needs you",
        render: () => (
          <StatusRing tone="attention" label="Needs you">
            <Mark id="agt_catalog_2" name="Iris" src={null} size="sm" shape="round" />
          </StatusRing>
        ),
      },
    ],
  },
  {
    module: "LineDot",
    name: "Line dot",
    purpose:
      "The dot that starts a status line: blue and breathing while work runs, amber and still while something waits on the person, faint and still while only background work runs.",
    use: ["The start of a line whose words say the same state"],
    avoid: ["A state no words beside it say", "A row that needs the person: use Needs-you dot"],
    variants: [
      { name: "Working", render: () => <LineDot tone="working" /> },
      { name: "Needs you", render: () => <LineDot tone="attention" /> },
      { name: "Background", render: () => <LineDot tone="background" /> },
    ],
  },
  {
    module: "FailureLine",
    name: "Failure line",
    purpose:
      "A failure in a list that opens where it can be put right, with its code and the count of others behind it. Only the dot has the failure color.",
    use: ["What failed while the person looked at another view, in the sidebar's rows"],
    avoid: ["A failure beside what failed: use Inline alert", "A failure with nothing to open"],
    variants: [
      {
        name: "One",
        render: () => (
          <FailureLine onClick={() => undefined}>
            application_timeout: Lervo could not start the work.
          </FailureLine>
        ),
      },
      {
        name: "With more behind it",
        render: () => (
          <FailureLine onClick={() => undefined} more={{ text: "+2", label: "2 more" }}>
            application_timeout: Lervo could not start the work in website.
          </FailureLine>
        ),
      },
    ],
  },
  {
    module: "WorkingLine",
    parts: ["SweepingWords"],
    name: "Working line",
    purpose: "What the agent is doing right now, at the end of the conversation.",
    use: ["The open conversation while its agent works, or while the core creates its workspace"],
    avoid: [
      "Status of a workspace that is not open",
      "Progress with a known end",
      "A wait for the person's own action: use Waiting",
    ],
    variants: [{ name: "Default", render: () => <WorkingLine label="Writing a reply" /> }],
  },
  {
    module: "DisclosureCaret",
    name: "Disclosure caret",
    purpose:
      "Marks a line that opens. It turns with what it opens, over motion.duration.enter as it opens and motion.duration.leave as it closes, on the fade easing.",
    use: [
      "A tool line, a notice, or a failure in the conversation, whose details open under it so the line stays where it was pressed: closed toward the end, open pointing down",
      "A conversation's fold in the sidebar, which opens under it: closed toward the end, open pointing down",
      "A footer notice or the project switcher, which open downward: closed pointing down, open pointing up",
    ],
    avoid: [
      "A menu or a select, whose arrow stays still",
      "A caret a view turns with its own transition: the motion check fails it",
    ],
    variants: [
      {
        name: "Closed, toward the end",
        render: () => <DisclosureCaret open={false} turn="end-down" />,
      },
      {
        name: "Open under the line, pointing down",
        render: () => <DisclosureCaret open turn="end-down" />,
      },
      {
        name: "Closed, pointing down",
        render: () => <DisclosureCaret open={false} turn="down-up" />,
      },
      { name: "Open, pointing up", render: () => <DisclosureCaret open turn="down-up" /> },
    ],
  },
  {
    module: "FoldMark",
    name: "Fold mark",
    purpose:
      "The fold at the end of a row whose children it shows or hides, for the pointer only: the row is the control, and its arrow keys fold it.",
    use: ["A conversation's fold in the sidebar, at the end of its row"],
    avoid: [
      "A line that opens its own details, which is a line button with a disclosure caret",
      "A fold that is the only way to show the children, since it takes no tab stop",
    ],
    variants: [
      { name: "Folded", render: () => <FoldMark open={false} onToggle={() => undefined} /> },
      { name: "Unfolded", render: () => <FoldMark open onToggle={() => undefined} /> },
    ],
  },
  {
    module: "Presence",
    name: "Presence",
    purpose:
      "The motion of anything a view shows only sometimes: it fades in over motion.duration.enter and out over motion.duration.leave, so nothing pops in or vanishes.",
    use: [
      "A notice, an inline error, the working line, a wait, or a control the core enables",
      "Every element that comes and goes, unless a motion comment names another catalog row",
    ],
    avoid: [
      "Whole views: use ViewPresence",
      "Rows that leave a list: keep them with useDeparting, so they fade out where they were",
    ],
    variants: [
      { name: "Leaving", render: () => <PresenceDemo /> },
      { name: "Glass that rises", render: () => <RisePresenceDemo /> },
    ],
  },
  {
    module: "ViewPresence",
    name: "View presence",
    purpose:
      "The main area's change of views: the old view fades out over motion.duration.leave as a still copy of how it last looked, and the new view fades in over motion.duration.enter, starting halfway through.",
    use: ["The main area, between the start screen and a workspace, and between workspaces"],
    avoid: [
      "A change within one view, such as a button that becomes its wait: use Presence",
      "Content whose leaving copy must stay interactive: the copy takes no clicks",
    ],
    variants: [{ name: "Changing views", render: () => <ViewPresenceDemo /> }],
  },
  {
    module: "Waiting",
    name: "Waiting",
    purpose:
      "What Lervo is doing, where the wait happens: in place of the control an action came from, where a view's content will appear, or in the connection status. It shows after motion.duration.wait.",
    use: [
      "An action the person took, named step by step, such as removing a workspace",
      "A view whose content is opening, such as a conversation",
      "Reaching the session host",
    ],
    avoid: [
      "An agent's work: use WorkingLine",
      "Paging within a view: the view keeps its place and the page joins when it arrives",
      "Text with an ellipsis, Loading, or Please wait",
      "A spinner, a placeholder that looks like data, or a control left disabled beside it",
    ],
    variants: [
      { name: "An action's step", render: () => <Waiting label="Stopping the session" /> },
      { name: "A view opening", render: () => <Waiting label="Opening the conversation" /> },
    ],
  },
];
