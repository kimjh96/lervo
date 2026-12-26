<!-- lervo-release package="@lervo/ade" version="0.27.27" schema="1" -->

Needs the Lervo CLI 0.105.2 or later.

## What's changed

- Cards and file chips show their edge in dark mode again, and the start choices light up when a folder is held over them.
- Draw the status line's press, its meta words, and its scrolling list with shared interface components, and the question line's dot with the shared status dot; nothing looks different.
- Ending a command for its memory no longer ends a background program of Lervo that the command started in its last second and whose mark showed late.
- Keep following the conversation when it becomes shorter for a moment as new items arrive
- Keep following the conversation when many messages arrive at once while the Mac is busy
- Keep Page Up and the other scrolling keys from being lost while a conversation just opened or a message arrives
- Keep the reader's place when a long conversation read back lets go of its oldest messages while they scroll up from its end
- Let Page Up and the other scrolling keys leave the end of a conversation while new items arrive
- Opening a long conversation and scrolling up at once no longer pulls the rows back when you reach the top.
- Scrolling a conversation takes less work: the rows already in view are no longer drawn again at each step
- The line that tells of a command ended for its memory is written as soon as the command is gone, not always a second later, so it stays beside the failed command.
- The program that runs agents' sessions now moves to an installed update that was slow to answer. Before, one late answer, for example while macOS checked other new programs, kept it on the old version until the next update.
- The two halves of a scroll's record, what the display showed and what the page did, now always end by the same limit, which the app sets in one place.
