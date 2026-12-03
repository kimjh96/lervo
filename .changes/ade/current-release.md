<!-- lervo-release package="@lervo/ade" version="0.19.0" schema="1" -->

Needs the Lervo CLI 0.72.0 or later.

## What's changed

- A conversation says when Lervo holds work its agent sent to another conversation, why, and the earliest time it goes out.
- A folded conversation keeps its working ring while an agent works in it or under it, and every sidebar conversation row keeps one height, with or without the ring
- A Lervo notice the app does not know reads as a plain sentence, and its code shows only when you open it.
- A Lervo notice the app does not know reads as the sentence Lervo sends with it, and a failed save of waiting messages says so.
- A message no agent got goes back to you and leaves no agent busy, and Stop says the agent stopped only once it did
- A message to an agent is no longer lost when Lervo does not answer for it: it waits with the agent's later messages and goes out when Lervo answers again
- Conversations show a stopped agent loop, the messages held for it, and its resume, instead of a budget pause.
- Every mark in an overlapping group keeps its letter in its own middle again, as it did before
- Hide the core's work_mentions line, which carries the backed names of an agent's message, and keep a turn's summary on the last item that shows.
- Jump to latest appears where it rests with its glass and whole shadow, scaling from its bottom edge, instead of rising from below
- Lervo can start an agent's next turn while every agent rests or after a restart, and an agent you stopped starts nothing until you write to it
- Menus, the working line's lists, and Jump to latest cast a close, soft menu shadow instead of the window's, and the @ suggestions show one list without headings, with Joins when mentioned first
- Name `lervo agent memory promote` in the conversation's quiet lines.
- Name `lervo agent memory record` in the conversation's quiet lines.
- Name `lervo agent memory retire` in the conversation's quiet lines.
- Name `lervo agent memory show` and `recall` in the conversation's quiet lines.
- Name `lervo agent memory usage` in the conversation's quiet lines.
- Name every working agent: a project switch no longer leaves the last project's team in the sidebar, and the working line never shows an activity without its agent
- Name lervo knowledge proposal as a quiet line in the conversation.
- Name lervo workspace sweep acknowledge as a quiet line in the conversation.
- Name the agent's withdrawal of a commitment Lervo captured by mistake in the conversation.
- Pressing the background work on the working line shows its list, which opened out of sight before
- Show the Stop gate's lines for a conversation's lead, and name lervo agent commitment add, done, wait, and hand in the conversation's quiet lines.
- Stop says the agent stopped only once it did, also while your message is still being written to an agent that does not read it; such an agent is ended after two seconds and the message comes back
- Stop works at once while Lervo is slow or gone: an agent that does not stop in two seconds is ended with the commands it started
- The dot before background work on the working line keeps the same space on both sides and no longer touches the words before it
- The session host carries each session's turn activity and background work in its status, keeps a session with background work running, and reports the work's counts when the session exits
- The sidebar footer says No Lervo knowledge yet when this host has none of the current project's knowledge, with how to export and import it.
- The working line names the lead with its state while work in the background shows beside it, as it names several agents at work
- The working line names what each agent's turn does: Thinking, Waiting, Compacting, Retrying (2/10), or Working when nothing more is known, and a compaction no longer shows a divider
- The working line's chip shows its agents' marks as one overlapping group, as the sidebar and header do, and a covered mark's letter sits whole in the part that shows
- The working line's lists appear with their surface and shadow whole from the first frame, and only what they hold fades in
- The working line's words crossfade in place when an agent's activity or the counts change, and the agent and background lists rise from the control that opened them, with their shadow whole
- Work an agent left running after its turn shows in the background: a still, faint ring in the sidebar, a quiet part on the working line that opens its list in place, and past three agents the working line names two and how many more
- Your reply goes out once and stays in the reply card, read-only, until the agent has it; after a restart the app asks what became of it before you can send it again, and a reply that did not arrive comes back with a line that opens to its code
