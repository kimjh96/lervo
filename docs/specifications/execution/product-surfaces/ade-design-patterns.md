# Lervo ADE patterns and content

Status: `active`
As of: 2026-12-01

This specification is the patterns and content chapter of the [design system](ade-design-system.md). A pattern says how the ADE handles one recurring situation, with the components, copy, and motion it uses. Content rules say how the ADE writes. Both follow the design language. Components and their rules are in the design system, colors and type in the [visual language](ade-visual-language.md), and timing in the [motion principles](ade-motion.md).

## Patterns

### Status

- **Words.** A workspace or session is "Working" or "Needs you"; once its work is finished it shows nothing, no word included ([craft rules](ade-craft.md), 21). The sidebar shows them by marks, rings, and the needs-you dot, each with its word as its accessible name, and the working line names the activity in the open conversation, such as "Writing a reply".
- **Not by color alone.** Every status carries text for assistive technology, and working differs from needs-you by more than color: a working ring breathes, and the needs-you dot stays still.
- **Where.** Status lives in the sidebar and the working line, never in the header, so it never appears twice.
- **Quiet until it needs the person.** Work in progress shows on the row itself: a working conversation's row ends with the marks of the agents working in it, overlapped in one group inside one thin breathing ring (`WorkingMarks` in a `StatusRing`), and its title keeps the primary color; an agent's own mark wears the same ring ([craft rules](ade-craft.md), 21). Only what needs the person adds a sign: the still amber dot beside a conversation or project, or an amber ring around an agent's mark.
- **Changes.** The needs-you dot and an agent's ring fade in once; the dot and the amber ring then stay still. A finished status is removed, with no celebration.
- **The working line's dot.** The working line carries one working dot, at its start, for the whole line. It is the working dot while any agent on the line runs a turn, and the same dot, still at the breath's faintest, while only work in the background runs. While neither runs, the line has no working dot. The background part after the turns has no dot of its own: the separator and its tertiary words set it apart. A dot in the middle of the line read as the background agent's status alone (owner, 2026-12-05; Mira's mockup, pli_2b3cfa71). The amber needs-you dot is not the working dot and keeps its own place: before each waiting agent's whole entry, which reads in amber, as "● Orin · Needs you", before "Needs you" when the lead waits alone, and before the marks of a chip that holds one ([Lervo ADE rooms](ade-rooms.md)).
- **Notifications.** A desktop notification fires only when a workspace the person is not watching starts needing them or finishes.

### Failures

- **Code, then words.** Every failure shows its stable code with a plain explanation and the next step, in `InlineAlert`, where it happened. The interface never replaces a failure with a state of its own, such as an empty list.
- **Placement.**
  - A failed start returns to the start screen with the instruction intact.
  - A failed mode switch shows in the header.
  - A failed send shows under the reply card and keeps the text.
  - A list that failed to reload keeps the last list and says so.
- **Parameters.** When the session host or the core names a stage or a reason, such as `stage: workstream` or `reason: command_unsupported`, the explanation uses it.
- **Recovery.** A failure keeps what the person made, so trying again is one action. The ADE never offers a retry that cannot succeed.

### Waiting

Every wait in Lervo follows one system, so the person always reads a wait the same way. It applies to every new feature: a wait that fits none of the kinds below changes this section before it ships.

**Principles**

- **Name the activity, where it happens.** A wait says what Lervo is doing, in the place the person is looking: "Stopping the session" in place of the control they pressed, "Opening the conversation" where the conversation will appear. The rest of the window stays usable. No modal, overlay, or full-window cover.
- **Say nothing for short waits.** A wait shows only after `motion.duration.wait` (300 ms). Most local actions end sooner, and a line that flashes for a few frames reads as a fault. The first connection waits `motion.duration.waitLaunch` (1,000 ms), because the kept lists show meanwhile.
- **One look.** The words are tertiary, and a band of `color.text.highlight` sweeps across them over `motion.duration.shimmer`: brighter words in dark mode, lighter words in light mode, so it reads as light passing in both. A darker band in light mode barely showed (2026-11-24). Under reduced motion the words stay still. Lervo has no spinner, no progress ring, and no placeholder that looks like data.
- **Steps, not a stalled line.** An action with several steps names each one as it begins, in the same place: "Stopping the session", then "Removing the workspace".
- **The control gives way.** Pressing a control answers at once: the control, and an offer or question it belongs to, fades out. Its wait takes the same place only if the action outlasts `motion.duration.wait`, so a fast action never flashes a loading line, and the result follows there. A disabled control is never left beside it.
- **One wait per place.** Two waits never stack in one place: while a session host restart runs, its line stands for the connection status, which hides until the restart ends. The sidebar footer shows one line in all ("Sidebar footer notices").
- **The result is the confirmation.** A wait ends in the result itself, such as the row leaving the list, never a "Done" message. When the screen shows no sign of the result, such as a restarted session host, a past-tense line states it in place for `motion.duration.settle` and then leaves: "Restarted" in the sidebar footer. A failure ends the wait with the failure where it happened, as "Failures" defines.
- **Nothing pops in or vanishes.** A notice, a line, or a wait that comes or goes while the person watches fades in and out (motion, "Coming and going").

**Kinds and components**

| Kind                      | What the ADE shows                                                                                                                                                                                    | Component     |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| The agent works           | The working line at the end of the conversation names the activity, with the working dot: "Writing a reply", "Read is running", "Thinking", "Waiting", "Compacting", "Retrying (2/10)", or "Working". | `WorkingLine` |
| The core creates work     | The pending workspace at once, with the instruction as its first message and "Creating the workspace" as its working line.                                                                            | `WorkingLine` |
| The person's action       | The wait replaces the control the action came from and names each step: removing a workspace, restarting the session host.                                                                            | `Waiting`     |
| A view opens              | Where the content will appear: "Opening the conversation". A conversation seen recently shows its last window at once instead.                                                                        | `Waiting`     |
| Reaching the session host | The sidebar footer's line with a breathing dot: "Connecting to Lervo", "Reconnecting". Open views stay.                                                                                               | Footer notice |
| Paging within a view      | Nothing: the view keeps its place, and the page joins when it arrives.                                                                                                                                | None          |
| Loading a list            | The last list stays. A first load shows nothing until it arrives, never a placeholder that looks like data.                                                                                           | None          |
| Known progress            | Determinate progress that animates `transform: scaleX`, with the count or size in words. It ships with its first use.                                                                                 | Not yet       |
| Launching                 | The window opens with the Lervo mark until the first lists load, the session host is unavailable, or the cold-start budget passes.                                                                    | Launch view   |

**Other situations**

| Situation                | What the ADE shows                                                                                                                                                                |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A reply streaming        | The text flows in at the pace the motion principles set. The working line names the activity.                                                                                     |
| Session host unavailable | The sidebar footer's "Lervo could not start · Try again" stays still: it is a failure, not a wait. Commands that need the session host fail with their code where they were made. |
| An older installed Lervo | The start screen starts the core's default agent and says that updating Lervo adds the choice. Nothing else changes.                                                              |

**Copy.** A wait is a present participle and its object, in sentence case, without a period: "Opening the conversation". It never uses an ellipsis, "Loading", or "Please wait". The message catalog test rejects all three.

- **No standing explanations.** A screen the person sees every time says nothing they already know. The start screen shows the question and the instruction card; it adds a note only when something is missing, such as a registered repository, or when an older Lervo limits the choice. Sending shows what Lervo does: the pending workspace names it.
- **Empty is a fact, not a failure.** An empty list says what is missing and how to add it, such as registering a repository. An unknown state never reads as empty.

### Navigation and selection

- **The first click acts.** A click on the Lervo window while another app is in front presses what it lands on. Such a click reaches the page broken in one of two shapes, and the page completes it unless a real `click` arrives first. In the first, WebKit spends the whole click on bringing the window forward, so the shell reports an activation that followed a left mouse press within half a second, with the pointer over the window's content, and the page presses the control there. In the second, recorded from the owner's own clicks, WebKit hands the page the click's release before its press, so no `click` follows, and the page presses the control where the press landed. A click on empty space or the title bar presses nothing; Command-Tab and the Dock press nothing. The page presses the control with a click of one press (`detail` 1), as the pointer's own click would be, so a control that tells a key's click from the pointer's, such as the title that rings only from the keyboard or a menu that marks its first row by key, reads it as the pointer's; `element.click()` made a key's click (Orin, 2026-12-06).
- **The workspace list** is the one navigation. Selecting a row opens that workspace at once; selecting the open one changes nothing.
- **The header** names the workspace by its title, which pressing renames in place ([Lervo ADE sessions](ade-sessions.md), "Renaming and pinning"). The header shows no branch and offers none to copy, in the header or in the conversation's menu. A conversation holds several agents' worktrees, each on its own branch, so one branch name, wherever it sat, would read as the conversation's, and the owner did not use the copy (owner, 2026-12-06; mockup ade-owner-feedback-0606, item 6).
- **A conversation's row** offers "Rename" and "Pin" or "Unpin" in its context menu, as a project's row offers its own; the pinned conversations lead the list.
- **What stays, stays still.** The workspace list, the header, and the reply card keep their places through every change, as the motion principles require.
- **New work.** "New work" and its shortcut open the start screen with the instruction focused.
- **Narrow and zoomed windows.** Below the breakpoint, the workspace list narrows to `layout.sidebarMinWidth` instead of hiding, so no navigation disappears. The macOS window controls keep the list's strip. Titles truncate before controls do.
- **One conversation.** The ADE shows the native conversation only, so the header holds no mode switch ([ADR-0617](../../../decisions/execution/applications/0617-offer-only-claudes-native-conversation-in-the-ade-for-now.md)). A workspace last opened in the terminal opens in the native conversation.

### Keyboard

- **Every action has a keyboard path.** Shortcuts use the platform's command modifier, and `Kbd` shows them beside the action they run.
- **Shortcuts.** `⌘N` opens new work. Enter sends from an input card, and Shift+Enter adds a line. Escape in the reply card stops the agent's turn while it works. Input-method composition never sends or stops.
- **Focus order** follows the visual order: the workspace list, the header, the content, then the input card.
- **Focus on open.** The start screen focuses its instruction when it opens and on each "New work". A dialog takes the focus as it opens, on the field its form names or else its first field. A menu keeps the focus and names its chosen item as its active descendant. An overlay returns focus to the control that opened it when it closes; a dialog that a menu opened returns it to the menu's control (`ui/focus-return.ts`).
- **Folding.** A row that holds a folded list, such as a conversation with sub-conversations, unfolds with the right arrow and folds with the left arrow, as a macOS sidebar does; Enter opens it.
- **Scrolling regions.** A region that scrolls apart from the page, such as a code block, a wide table, a tool's output, or an opened list, joins the focus order while it has more to show than fits, so the arrow keys scroll it (`ui/scroll-focus.ts`). WebKit never focuses one by itself. A list whose every row is a control, such as the workspace list, needs none.
- **Hidden parts leave the focus order.** A part that fades out while it stays mounted, such as the working line away from the live end, is inert until it shows again.
- **Full keyboard access.** macOS moves Tab between buttons only when the person turns on keyboard navigation, as in every Mac app. Text fields and selects take Tab always.
- **The reply card.** At rest, with no text and nothing attached, the reply card is one line: its placeholder alone, "Reply or give a new instruction". While the person writes, it stays one line, with send at the end of that line, until the text wraps or a line break is typed; then the field grows a line at a time with the text, up to its most lines, and send stays at the end of its last line. An empty or one-line reply needs no more room, so the owner reverted the card's opening to three lines as the person starts to write (owner, 2026-12-06; pli_870175b5). Attached images and files take their own line above the field, so a card that holds them at rest is that line and the field's one line, with send, since what waits can be sent alone. It shows no attach button, no key hints, and no recipient: a mention's highlight already names who the reply reaches. Files and images come in by pasting or dropping them on the card; pasting works from the keyboard too, such as a file copied in Finder with ⌘C and pasted with ⌘V. The owner confirmed this card without the attach button that mockup v4 drew, and without edges on its file chips (owner's confirmation, relayed by Yuna, pli_54ae4606). Files dragged over it tint it with the accent and show "Drop to attach" where the tray goes, with no edge (owner, 2026-12-05; composer mockup v4). A press anywhere on the card puts the caret in its field and moves nothing: the card keeps its one line. While the agent's turn can be stopped, the stop button shows at the end of the one line at rest, as send does for what waits. However many lines it holds, the field's first line starts 12 px below the card's top, `space.6` of the card and `space.6` of the field, so the words sit as far from the top as from the sides, and the first line never moves inside the card as lines are added: it rides only with the card's top edge. The three-line card set it 20 px down while the line set it 12 px down, and the placeholder dropped 8 px the moment the card opened (owner, 2026-12-06; mockup ade-owner-feedback-0606, item 1).
- **The start card.** The start screen's instruction card stays three lines tall and never closes to one line, since it holds the first instruction. Its bar holds the participants chip at the start and send at the end. Send is the reply card's circle at `size.control.md`: the accent once there is text or something attached, and the hover fill with the tertiary icon before. The participants chip, and the provider select when more than one provider is installed, are quiet: no fill until the pointer is over them or they are open, at `size.control.md` with `radius.full`. The provider select chooses which provider's command-line tool starts the conversation; with one provider it does not show, and the mockup draws that case. Like the reply card, the start card shows no attach button and no key hints: files come in by pasting or dropping them on it. Its surface follows the [craft rules](ade-craft.md), 2 (owner's confirmation, relayed by Yuna; New work mockup v6, pli_a9b3095d). Its first line starts 12 px below its top, as the reply card's does, and its end inset is `space.10`, as the reply card's is (mockup ade-owner-feedback-0606, item 1). Until Eren's change for the confirmed mockup ade-owner-feedback-0606, the first line starts 14 px down and the end inset is `space.14`.
- **Focus is always visible.** A control draws `focus.ring` around itself, and a container that holds the focused field, such as an input card or the conversation frame, draws it for the field. An input card draws the ring only when its field took the focus from the keyboard, and drops it at the first keystroke, after which the caret shows where the person writes; a press of the pointer shows the caret and no ring. A text field matches `:focus-visible` on every press, so the card records how the focus arrived instead (owner, 2026-12-05). Focus that the app moves by itself counts as a press, even right after a key: the start screen focusing its instruction as it opens, on "New work" or `⌘N`, shows the caret and no ring (New work mockup v6). The conversation's title edited in its header follows the same rule. Editing shows as the hover's quiet fill (`color.surface.hoverFilled`), reaching `space.8` past the words on their sides and `space.2` above and below the words' own height (a line height of 1), 21 px tall, by its padding, so not one glyph moves, with the whole title selected and the caret. Pressing the title with the pointer draws no ring. Return or Space on the focused title draws the ring inside the fill, at `focus.ring.inset`, until the first key. The header's title clips that room, not the words' box, so the fill and the ring show whole. The ring had hugged the words at once on every press (owner, 2026-12-06; mockup ade-owner-feedback-0606, item 5). The window records whether the person's last input was Tab or Option-Tab, the keys that move the focus, or anything else (`ui/focus-modality.ts`), and `check-focus.mjs` rejects an input card whose ring for its field does not wait for `data-keyboard-focus`. A ring that its container would clip, in a row or a scrolling region, sits inside at `focus.ring.inset`. `apps/ade/scripts/check-focus.mjs` rejects a control without a ring, a scrolling region that cannot take the focus, an overlay that never returns it, a dialog that never takes it, and a menu that never names its chosen item. It cannot catch:
  - a control whose class is built at run time, or a control drawn by a component that passes its class in, such as a field given `className`;
  - a part that fades out while it stays mounted and focusable, such as the working line before it became inert;
  - a fold or other action that only the pointer reaches, such as the sub-conversation fold before its row took the arrow keys;
  - whether a ring shows whole, which only a render shows.

### Input

- **Drafts persist.** An unsent instruction or reply survives switching workspaces and restarting the app, per workspace.
- **Sending.** The send control enables only when there is something to send. Sending clears the field at once, and a failed send puts the text back with its failure, so nothing is lost.
- **Stopping.** While the agent works, the empty reply card's button is Stop, a filled square; its icon changes in place, and typed text turns it back into send. A failed stop shows under the card, and the agent keeps working.
- **Choices.** A `Select` keeps an option that cannot be chosen now visible and disabled, with the reason in its text, such as "Codex (not installed)".

### Notifications and notices

- **Desktop notifications** follow the status pattern and carry the workspace's title.
- **Lervo notices** in a conversation state a condition and what continues, fade in once, and never interrupt.
- **A notice is not a speaker.** A notice drops the bold "Lervo" source a speaker's line has; its sentence already names Lervo. It sits on a faint tint of its severity's color, at `radius.md` with `space.6` above and below and `space.10`/`space.12` on its sides, reaching out to the side by its padding so its words start where the turn's words do, and leads with its severity's 14 px icon in that color. Its sentence stays in `color.text.secondary`. Information takes an "i" in a circle in `color.status.info` on a 9% tint; a warning, a triangle in `color.status.needsYou` on a 9% tint; a failure, a "!" in a circle in `color.status.failed` on an 8% tint. A bold "Lervo" on Lervo's tool lines and on its notices would have read as one kind of line, and an untinted information notice broke the family (owner, 2026-12-06; mockup ade-tool-lines). Every Lervo notice takes this shape through one component, `Notice`: the conversation's notices, the line about a message nobody can tell the agent got, a notice the app does not know, and the notices of how new work started. A notice that opens, to a code or to the person's words, is one button: its caret turns at the end of its first line, its tint deepens to 14% under the pointer, and what it opens shows under its sentence inside the tint.
- **Severity is the sentence's.** Each notice sentence has one severity, set beside it (`features/conversation/view/notice-sentences.ts`), never guessed from its words. Information means nothing was lost and nothing is asked; a warning, that something may not happen unless the person acts; a failure, that something did not happen.

  | Severity    | Codes                                                                                                                                                                                    |
  | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | Information | `core_decoding_slow`, `turns_waiting`, `turn_stopped`, `stopped_with_work`, `stopped_work_left`, and `work_inactive` without a `reason` (the repository upgrades when Lervo next starts) |
  | Warning     | `core_link_unavailable`, `work_call_unrecorded`, `work_message_unrecorded`, `work_turn_unrecorded`, `owner_words_unsaved`, `work_stop_unsaved`, `stop_unsaved`, `work_message_unsure`    |
  | Failure     | `message_not_given`, `provider_turn_failed`, `conversation_item_invalid`, `core_decoding_failed`, `stop_unkept`, and `work_inactive` with a `reason` (the upgrade failed)                |

  A code with more than one sentence, such as `work_inactive`, gives each sentence its own severity, because an upgrade that waits has lost nothing while one that failed has. `work_message_unsure`, which opens to the message Lervo is unsure about, is a warning: the person may need to send it again. A code the app does not know shows as a warning, so an unknown problem is never quieter than a known one. The notices of how new work started take theirs the same way. "Started without a Product Owner" is a failure; work that writes without claiming its paths, a base that may be behind (`fetch_failed`), and a base without Lervo's unpublished knowledge commits (`knowledge_state_unreadable`, `replay_incomplete`) are warnings; a base the repository decides (`no_upstream`, `base_unresolved`) is information. A new code adds its severity with its sentence, and `test/notice-severity.test.ts` rejects a sentence in the catalog without one.

- **A notice the app does not know**, such as one a newer Lervo sends, reads as the sentence the notice carries ([protocol](ade-session-host-protocol.md), "A notice's sentence"), or, without one, as "This version of the app cannot show this notice." Its code shows only when the person opens the line. ADE 0.18.0 showed "Lervo notice: room_exchange_held" to the owner (2026-12-02).

#### Sidebar footer notices

The sidebar footer holds the notices about Lervo itself: the session host, the Hub, restarts, updates, and the current project's Lervo knowledge (owner-confirmed mockup, 2026-11-30).

- **One line, one shape.** Every notice is the same line: a status dot, a short sentence, at most "+N", then one small action on the secondary fill, without an outline (the owner chose A on 2026-12-04, as craft rule 6 says), or a caret. The dot is red (`color.status.failed`) for a failure ("Lervo could not start", "Restart failed"), amber when work is blocked or the state is stale, accent when there is something to do, a breathing working dot while Lervo waits, and tertiary for a passing result. The sentence is short, but a sentence that does not fit is never shortened or cut with an ellipsis. When a sentence and "+N" do not fit beside the action, the action alone moves to the right end of a second row, under "+N"; "+N" and the caret stay at the right end of the first row, on the sentence's first line. Lines that fit keep one row, and nothing ends in an ellipsis at any width. On one row, the dot, the sentence, "+N", and the action or caret share one vertical center; a wrapped line centers its first row the same way. The layout follows the content, never the notice's kind. At 232 px the start failure, worded by owner rule `rule_53ad90c706c3bb565c226236` as "Lervo could not start · Try again", takes two rows; at the 160 px minimum, which applies below a 760 px window, every line with an action does. A sentence too long for the narrowest sidebar wraps between words, with the dot, "+N", and the caret on its first line, and a detail's code breaks inside the sidebar.
- **The most urgent notice shows.** Highest first: "Lervo could not start · Try again" (the session host could not be started or reached, with its code in the detail), "Hub unreachable", "Restart failed · Try again", "Lervo updated · Restart", "No Lervo knowledge yet", then one wait ("Restarting", "Reconnecting", "Connecting to Lervo"), then "Restarted". "+N" counts the other notices among the first five; waits and "Restarted" count in nothing. A wait shows only when nothing counts and only after its delay ("Waiting"); "Restarted" shows for `motion.duration.settle` only when nothing else does.
- **Details open in place.** Pressing a line opens every counted notice under it, as a disclosure does, each in the same line shape with its detail. A detail takes two lines or fewer; only "No Lervo knowledge yet" runs longer, because it names two commands, and it goes away with the time-limited exception below. No dialog or sheet. A new top notice closes the details.
- **One restart.** "Lervo updated" is one line for a newer installed application, a session host of another build than the application's, and a resident core that runs an outdated CLI. Its detail says what Restart ends. When only the application restarts, it reads "Working agents keep working." When the session host restarts too, it counts the turns that run now in every listed conversation, a turn that waits for the owner's answer included, and never a status the list no longer names: "No agent is working now, so nothing stops. Conversations continue." with none, and "2 working agents' turns stop. Conversations continue." with some. The dot is the accent, and amber (`color.status.needsYou`) while that restart would stop turns that run, so the owner picks the moment; red stays for failures. It follows the work: it turns back to the accent when the last turn ends, its color changes over `motion.duration.color`, and the line stays still (Mira's mockup, pli_b5033c07). One press restarts everything the line stands for ([session-host protocol](ade-session-host-protocol.md), "Restarting into a newer application"). A failure reads "Restart failed", with "Nothing stopped ({code})." as its detail, and Try again runs the same restart again.
- **A host without the project's knowledge.** "No Lervo knowledge yet", with an amber dot and a caret, shows while the core's `repository.list` reports the current project's `knowledgeEmptyHost` ([projects](ade-projects.md), "Core link"). Agents on this host then work without the project's owner rules and skills, so it ranks under the lines owner rule `rule_53ad90c706c3bb565c226236` orders and above every wait. Its detail reads "Run `lervo knowledge store export` on a host that has it, then `lervo knowledge store import` here.", with both commands in the mono face and free to wrap inside the 160px sidebar ([knowledge store](../../knowledge/knowledge-store.md#a-host-without-a-store)). It offers no action: the bundle comes from another host. This manual instruction is a time-limited exception while ADR-0694 leaves one Mac and nothing fills an empty host; plan item `pli_3bc10204` has Lervo fill it over the environment-target path, show "Copying Lervo knowledge", without an ellipsis (craft rules, 9), as an in-progress line with a breathing dot that +N does not count, show a failure line first in the order if the copy fails, and then retire this instruction. It leaves when an import or a migration records the project in this host's store.
- **The Hub line waits for a Hub state.** "Hub unreachable", with "Last heard at {since}. Showing that state; new rules wait." as its detail, has its place and copy, but the ADE has no Hub connection state yet, so nothing shows it.
- **Place.** The footer is the list's sibling under it, on the sidebar's own surface, with no line between them: the list's bottom fade ends where the footer starts (owner's choice B, 2026-12-04). The list scrolls above the footer and never behind it. With no notice there is no footer.

#### Sidebar scroll edges

The sidebar's list fades its rows over `size.scrollEdge` (24 px), the one length every scrolling list takes, at an edge that hides rows: the top edge only while rows are hidden above, and the bottom edge, where the footer starts, only while more are below. A list that fits shows no fade. The fade is a mask, so it is the same on the sidebar's glass in both themes and adds no surface (owner-chosen mockup B, 2026-12-01). It comes and goes over `change` ([ADE motion](ade-motion.md), "Scroll edges").

### Messages from elsewhere

- **The sender's own message.** A message from outside the open conversation shows as its sender's message: the mark, name, and role on the speaker line, and the text in the body's type, with no card around it ([rooms](ade-rooms.md), "One timeline").
- **One origin marker.** The speaker line ends with at most one origin marker, and never a second. The marker is one 12 px icon in `color.text.tertiary` inside a 20 px round target that fills with `color.surface.hoverFilled` under the pointer. It carries no words: a title on every message is long and loud, and knowing that a message came from elsewhere is enough until the person asks. At the line's end it stays in one place however long the message is.
- **Which icon.** The marker names the one origin the person most needs, in this order:
  1. Another conversation: an arrow for the way the message moved in the conversation tree. The arrow is ↑ from a sub-conversation into its parent, ↓ from a parent into its sub-conversation, and ↗ from any other conversation.
  2. Another place it ran, once Lervo runs agents on more than this computer: a computer icon for another host, or a cloud icon for a cloud worker. They take the same one place, so a new kind of origin never adds a second marker.

  A message from this conversation that ran on this computer has no marker.

- **The rest on a press.** Pressing the marker, or Enter on it, opens a popover under it, in the glass every popover uses ([craft rules](ade-craft.md), 1): `color.surface.floating` over the overlay blur, the `color.border.window` edge, and `shadow.menu`. The blur keeps its words readable over the messages behind it. It lists the conversation's title, which opens that conversation, or "a closed conversation"; where the message ran, "This Mac" or a host's or a cloud worker's name; and when it was sent. Escape, a press outside it, or the focus leaving it closes it, and the focus returns to the marker. The marker's accessible name says the same in one sentence, such as "From the sub-conversation Long waits, run on studio-mac, today at 14:02".
- **Why.** Each kind of origin would otherwise add its own chip, and the speaker line would fill with chips that all say one thing: where the message came from (owner, 2026-12-06; mockup ade-owner-feedback-0606, item 2). Until Eren's change for the confirmed mockup ade-owner-feedback-0606, such a message shows as a card that names the conversation in words.

### An agent's Markdown

- **One line shows less.** An agent's message and a question's text render Markdown, and emphasis beside Korean, Japanese, or Chinese text follows the CommonMark CJK-friendly amendment, so `**"quoted"**를` is bold. A place that holds one line reads only inline Markdown. A question's header shows plain text. An option's label shows plain text with inline code in the mono face, so bold never competes with the selected state. An option's description shows bold, italic, strikethrough, and inline code. None of them shows a link as more than its text, and a mark a place leaves out shows as its text without the symbols ([Lervo ADE sessions](ade-sessions.md), "Questions").

### Patterns still to come

These patterns are defined with the features that need them:

- **Evidence and verification.** The states `selected`, `loaded`, `injected`, `referenced`, and `used` never look promoted, and missing telemetry reads as unknown.
- **Undo and after-the-fact notices.** A consequential effect is reversible and reported after the fact, never gated by an approval dialog.
- **Settings, first run, and more than one host.**

## Content

### Voice and tone

- **Voice.** Plain, concrete, and calm. Lervo states what happened and what it verified, in the person's terms, without celebration or alarm.
- **Success** states the result and its limit: "3 checks passed", "1 file changed, not committed".
- **Waiting** names the activity: "Writing a reply", "Creating the workspace", "Stopping the session". "Waiting" in the patterns defines where it shows.
- **Failure** states what failed, its code, and the next step.
- **A notice** states the condition and what continues.
- **Another session's message** sits at the start of the line in a hairline frame, under _From lervo-b9_, so it never reads as the person's message or the agent's own.
- **A compaction** shows nothing in the conversation: the working line says _Compacting_ while it runs, and the `context_compacted` notice stays the core's record. Until 2026-12-02 it was a thin divider across the column, which the owner read as a message about the conversation rather than part of it.
- **A reply sent while the agent works** says _Queued · the agent reads it at its next step_ under its bubble until the agent's next item arrives.
- **A turn's summary** leads with how long the turn took, in at most its two largest units that are not zero and with no seconds past an hour, such as _45s_, _1m_, _1m 5s_, _2h 3m_, or _25h 1m_ (hours never turn into days), rounded down so it never reads longer than it was, and adds only what it did beyond the usual; its card shows only rows with something to say. "None", "Unchanged", and a passed check stay out.
- **A run of tool lines** reads as one block. Its lines sit `space.4` apart, and the block keeps `space.20` from the message before it and from the message after it, so a message never hugs one run and leaves the other far away (2026-11-28). A speaker line keeps `space.12` more above it, so a change of agent reads as a larger break than any step within one agent's turn. A closed line keeps no room for its details; an opened line's details keep `space.6` above and below them.
- **One tool-line shape.** Every tool line names its tool in bold in one name column, `type.meta.size` × 4.6 (57.5 px) wide, so each line's subject starts at one place: Bash's command, Read's path, TaskStop's task, and a Lervo call's sentence. A longer name takes its own width and pushes only its own line. A Lervo command the agent ran is named "Lervo" in that column, then what Lervo did in its plain sentence, such as "Lervo · Read its work". A path that truncates in the middle starts where its place starts, like every subject: the blank its cut to whole characters leaves falls after the path, because the file's name moves left by that blank, by a transform, so nothing is measured or fitted again. Measured on the real `ToolLine`, subjects started at 96.2 px after Bash, 96.8 px after Read with up to a character of blank before its path, 122.7 px after TaskStop, and 58 px for Lervo's unnamed lines; the confirmed shape starts all of them at 123.5 px (owner, 2026-12-06; mockup ade-tool-lines, pli_717eb713). Built, every subject starts at 123.5 px in the harness in both modes, and a cut path's ellipsis meets its file's name, measured on the place's fractional width.
- **Lervo's own work** in a turn reads as **Lervo** in the name column, then a plain past-tense sentence in the regular weight, a step quieter than the agent's tools, which read as code: **Lervo** _Searched for “login limits”_ or **Lervo** _Updated the workstream_, next to **Bash** `pnpm test`. Every Lervo CLI command has its sentence. The name column says Lervo once, so nothing after it repeats "Lervo" or the `lervo` program, in any sentence: _Ran a health check_, _Set up the repository_, _Upgraded the install on this Mac_ (Mira, 2026-12-06; pli_4cd42f45, pli_045b3140), and a test rejects a sentence that says it. A command the app has no sentence for reads as its subcommand in the mono face, as a Bash line does: **Lervo** `memory compact`. A help lookup reads _Looked up the help for `work assign`_, the overall help _Looked up the commands_, and the version _Checked the version_. A failed command reads as what was typed after `lervo` in the mono face, its subcommand and its flag as the line spells it (`-h` stays `-h`), with _failed_ in the result place at the line's end, as every tool's failure does: **Lervo** `workstream update` … _failed_, **Lervo** `--version` … _failed_. A past-tense sentence would say that what failed happened. A help lookup the line only implies, a bare `lervo` or a command group alone such as `lervo role`, adds no flag, so a bare `lervo` that failed names nothing, as a tool line with no subject does, and only _failed_ shows at its end; the shell-line reader's `typedFlag` tells a typed flag from an implied one (Orin, pli_d38f64de). A line that also runs other commands reads as **Lervo** and the sentence alone, **Lervo** _Read the workstream_, and its failure sits at its end the same way; opening it shows those commands with the rest. The owner found the shell tool's name and the other commands beside the sentence noise (2026-11-29), and later asked for the one name column, where Lervo's own name stands (2026-12-06). Opening the line shows the exact command and its output (approved 2026-11-25). A knowledge search ends with how many documents it found, _20 found_, and opens to the command and the documents in rank order: each title over its path, _stale_ beside a document Lervo marks stale, and how many more it found.

### Glossary

The interface and the documentation use these words with these meanings, and no synonyms.

| Term         | Meaning                                                                                              | Not                        |
| ------------ | ---------------------------------------------------------------------------------------------------- | -------------------------- |
| Workspace    | A worktree on its own branch, with its workstream and its agent session                              | Project, folder            |
| Workstream   | Lervo's durable record of one bounded piece of work: its objective, checkpoints, and next actions    | Task, ticket               |
| Repository   | A Git repository registered with Lervo on this host                                                  | Project, repo (in copy)    |
| Agent        | The provider CLI that does the work in a workspace, named by its product name, such as "Claude Code" | Model, bot, assistant      |
| Session      | One run of an agent in a workspace, which the session host keeps alive                               | Chat, thread               |
| Conversation | A session shown as messages, the native conversation                                                 | Chat                       |
| Instruction  | What the person asks a workspace's agent to do                                                       | Prompt, query              |
| Evidence     | What Lervo recorded about what happened, with its source                                             | Logs, proof                |
| Verification | A check Lervo ran and its result                                                                     | Test (unless it is a test) |

### Copy rules

- **Messages.** Every string comes from the message catalog with a static ID and a description for translators. Provider names come from the core's registry and are never translated.
- **Case and verbs.** Sentence case and concrete verbs. Buttons name their action: "Start", not "OK".
- **Failures.** The pattern is "Lervo could not [action][ at the [stage] stage]." followed by the code. The code is always present.
- **Empty states** say what is missing and the one action that adds it.
- **Shortcut labels** use the platform's symbols on macOS and words elsewhere, from the catalog.
- **Writing policy.** The `writing_en-human` policy applies, and the visual language's "Interface copy" section has the details.

### Localization

- **ICU messages.** Plurals and selects live in the message, never in code, and no string is built by joining fragments.
- **Expansion.** Layouts leave room for text 40% longer than English, and truncation keeps controls whole.
- **Direction.** Styles use logical properties, so a right-to-left catalog needs no layout change.
- **Fallback.** A locale without a catalog falls back to English.

### Accessible names

- **Controls** without visible text carry an accessible name from the catalog, such as "Start" on the send button.
- **Regions.** The workspace list is a navigation landmark and the content is the main landmark.
- **Live updates.**
  - The conversation is a polite log.
  - The working line and the sidebar footer's notices are status regions.
  - An inline failure is an alert.
- **Decoration** carries no name: the launch view and icons beside text are hidden from assistive technology.
