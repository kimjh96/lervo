<!-- lervo-release package="@lervo/ade" version="0.27.12" schema="1" -->

Needs the Lervo CLI 0.72.0 or later.

## What's changed

- A reader resting at the top of the loaded conversation stays on their line when the agent adds a reply, instead of moving back by the reply's height.
- Reading up a long conversation no longer jumps as rows and earlier pages load: the list keeps the row being read in place, and a tool line, a failed command, or a notice opens its details under it.
- Removing a workspace now says when it may hold the only copy of something, such as another repository in an ignored folder, and removes nothing then.
- The conversation list is built anew as a virtual list laid out from its end that moves the scroll only when the reader asks, by jumping to the latest message or to a question; it no longer corrects where the reader stands.
- The conversation list keeps the reader's place the way the reference chat list does, with the virtualizer's own size adjustments and none of the list's earlier correction logic.
- The shell's tests write their stand-in programs from a child process, so starting one on Linux no longer fails with Text file busy; the app itself is unchanged.
