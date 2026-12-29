<!-- lervo-release package="@lervo/cli" version="0.111.3" schema="1" -->

## What's changed

- `lervo knowledge lint` checks listed link targets first and reads only the relations of living documents, so a lint with nothing changed used 11 to 23% less CPU time at 2,000 to 8,000 documents.
- `lervo knowledge lint` no longer reads documents that did not change since the last lint, so a repeated lint used 30 to 45% less CPU time at 2,000 to 8,000 documents.
- A session's or subagent's start names each part it could not bring, with the reason and the command that reads it, and records which start it is before it reads anything else.
- A turn end keeps how it judged each landed commit when the default branch moves, so it no longer merges every open result again with Git after each landing.
- Ask at a merge commit about a document whose two sides Git merged by itself, not only one the author edited.
- Background knowledge assessment tells the model how many old changes have no known outcome, by reason, instead of sending the ID and hash of every one.
- Bring back the sentences of an owner rule that ended or were replaced when the owner states that rule again.
- Each lervo command loads its own code instead of every command's, so lervo --version, lervo agent memory, lervo knowledge, and lervo work start with less CPU time.
- Keep a committed line's break unknown, not corrected, when its branch was moved off the commit or Git cannot read the file.
- Keep a hosted session's rule parts and system prompt rules counted after /clear
- Keep an owner rule that ended out of force when Lervo reads words the owner said before its end.
- Keep the answer to a prompt within the length Claude Code shows whole, so the rules for every reply at its end always arrive.
- Keep the check for removed paths fast when many mentioned paths stand behind a link
- lervo --help and lervo terminal start faster than before the runtime was split: about 55 ms of CPU time in place of about 250 ms. Their output does not change.
- Looking for where a stale document's removed file or name went, Lervo skips files the knowledge policy excludes and finds files whose path is not ASCII.
- Name governing documents only for real files, not for the plain words of a command.
- Name the documents that freshness never judges because their name or folder keeps their text from being sent
- Name the start record a session start ran out of time on, beside the agent lookup that waited behind it.
- Read one agent memory entry without opening the agent's others, and ask for many at once, so lervo agent memory show and recall take less time.
- Say when a failed hook's own failure cannot be recorded, and keep session IDs of a served Stop out of the host's log.
- Show what a stopped knowledge query or lint could not store in lervo application attention
- Stop denying a tool call for wording an agent did not write: the words Claude Code retells before a call are counted, and never judged as the agent's own.
- The build follows a destructured export to the module that declares it. Commands and their output do not change.
- When a commit ends a merge, the document check asks about a change the other side made only in documents this side wrote.
