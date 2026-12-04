# Text that names an agent without work

Status: `planned`
As of: 2026-12-04

Part of [work records](../work-records.md) ([ADR-0700](../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md)). [Names](names.md) says which `@Name` mentions of a turn a record backs. An unbacked name calls nobody, and the sender's next turn says so. This document covers the other side: what the named agent sees.

## The problem

A name with no record behind it does not wake the named agent. That is ADR-0700's design, and it stays. But the named agent's next turn showed nothing of it either, so the words were lost. On 2026-12-03 Mira told Yuna at 23:47Z how the README work stood, and Sena left a note at 17:52Z. Neither named agent ever saw the words (pli_7cb8f4ac).

## What the named agent sees

The named agent's next turn opens with each piece of text that named it without work, once. Each line says who wrote it, when, in which conversation, and the first line of the words:

```text
[Lervo room] Text that named you without giving you work. It called nobody and asks nothing by itself; a name in your answer calls nobody either, so give or return work on a record if it needs some.
- Mira, 2026-12-03 23:47Z, in conversation wsp_…: "@Yuna README progress: install steps are written."
```

The line goes to the agent wherever its next turn runs, since the agent may not be in the sender's conversation. A turn shows at most 5, oldest first. It says how many more come with the next turns. Nothing is called and no record changes. The prompt hook adds the lines, the same way it adds the old room's held messages ([moving old records](../work-records.md#moving-old-records)).

## Where the first line comes from

When the sender's turn ends, the core already has the turn's last words in memory: it reads the names from them. For each name the saved end left in `plan.work.unbacked`, it keeps one entry in `text-mentions.json`, next to the hosted launch records in the user state directory. The entry holds the named agent, the sender's ID, conversation, and display name, the time the end was saved, and the first line of the words. The first line is the first non-empty line outside fenced code, with its spaces collapsed, cut at 160 characters. Nothing of the words goes into any event.

Of the two choices, this file keeps a bounded first line instead of reading the conversation's transcript when the named agent's turn starts. The reasons:

- **Privacy.** The first line is message content. Events are the repository's lasting record: they are append-only and cannot forget one message. The file is private to this host, and an entry loses its line as soon as it is shown. Only one bounded line is kept, never the whole message.
- **The prompt hook stays within its deadline.** Reading the transcript would read another session's whole transcript through its provider's adapter, inside the hook's time budget. The hook reads only this small file, as it does for the old room's held messages.
- **The words outlive the transcript.** The sender's worktree or session may be gone by the time the named agent's next turn starts. Its transcript would then be unreadable, and the line lost.

## Shown once

The hook marks the lines it showed only after the turn's context is prepared and recorded, or delivered by the context server, the same point as the old room's held messages. Marking clears the entry's line. An entry kept again is not added twice, so a turn end that is tried again does not show the words twice. Its ID is the sender, its conversation, the time, and the named agent. A turn whose context could not be prepared, or whose lookup ran out of the hook's time, marks nothing, so a later turn shows the line.

A held end, one whose command or subagent still runs, has its names judged and saved when its words go out ([names](names.md)). Its entries are kept then. Judging the held end later keeps nothing more. Its names may become backed then, when a change made while it waited reached the agent. The entry is shown anyway, alongside the work call that brings the same words.

The file keeps at most 256 entries. Shown entries are dropped first, then the oldest. Unshown entries are dropped only when a host has more than 256 of them.

## Failure meaning

- **The file cannot be read when a turn starts.** The turn says "Lervo could not read the text that named you without work (`text_mentions_unreadable`)". It never says none waited, and it marks nothing (rule_71ba2fb3).
- **The file cannot be written when the sender's turn ends.** The entry is not kept, and the named agent's turn shows nothing of it. The sender's own next turn still says the name called nobody, so the sender is told that the words reached nobody. The turn end itself is saved, and nothing waits on this write.
- **The turn end cannot be saved.** Nothing is kept. The end is tried again, and the retry keeps the entry.

## Tests

- Mira's 23:47Z case: her turn names `@Yuna` with no record. No call goes out and no record changes. Yuna's next turn shows Mira, the time, the conversation, and the first line, and the turn after it does not. Keeping the same entry again shows nothing new, and the file no longer holds the words (`work-room.test.ts`, `text-mentions.test.ts`).
- Sena's 17:52Z case: her turn gives Juno work and names `@Juno` and `@Noel`. Only Noel's entry is kept, and only Noel's next turn shows it.
- A held end keeps its names once, when its words go out.
- A turn that names nobody, or whose end could not be saved, keeps nothing.
- An unreadable file is said, not shown as empty. A turn shows at most 5, and the file keeps shown entries last.
- The first line skips fenced code and is cut at 160 characters.
