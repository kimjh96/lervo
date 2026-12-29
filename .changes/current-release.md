<!-- lervo-release package="@lervo/cli" version="0.110.0" schema="1" -->

## What's changed

- A knowledge query after an edit makes its snapshot ids and its stored index from only the groups of files that changed
- A knowledge query over a repository in which nothing changed checks its files with less CPU time and while Git answers
- A knowledge query that scans the repository in full no longer waits for each part of its cache to reach the disk.
- A long Claude turn on settings from an earlier release is paused once between two steps, so its session takes the current settings and goes on with the same work.
- A message the owner sends just as a Claude turn ends stays with its session when Lervo starts that session again.
- After a usage limit, Lervo's background knowledge work tries the provider again within minutes once an agent's turn on it ends normally, up to three times, beside its hourly tries.
- An owner rule held or stopped because of the owner's later words now names the later rule and quotes the texts that conflict.
- Background document checks no longer send a document or changed file whose name marks a possible secret, and ask again about a document once the uncommitted edit that held it back is gone.
- Background document checks now ask about living documents that still state a function, field, or code name the sources held when the line was written and no longer hold.
- Background document checks now give every suspect document its turn, judge changes of up to 256 files, and keep a correction when a file the document only links changes.
- Keep the owner rules and lessons a session start delivered in its answer when the base block fails or runs out of time
- lervo init now names the knowledge store in the policy file when an earlier run could move the knowledge but not write that file.
- Lervo now judges an agent's lesson again when the code lines or the work it names change, and rests a lesson that is no longer true. Resting keeps the text, and a lesson can be woken.
- lervo work approved says whether a reviewer approved a commit and which record says so
- Rebuild the document link answers when their stored basis does not read, and keep the rest of repository health when a folder has the name of a superseded state file
- Record a lesson read with agent memory show as read, so the background check against owner rules asks about it
- Say when a text agent memory recall could not read may be another agent's
- Search all of an agent's own memory with agent memory recall, and find a subject path by the words in it
- The file of calls offered to a running turn no longer comes back after the turn ends, and a call its notice made larger can always be read.
