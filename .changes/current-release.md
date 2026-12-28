<!-- lervo-release package="@lervo/cli" version="0.107.0" schema="1" -->

## What's changed

- A background document check that is told to stop or ends early keeps the answers and token counts it already has, and no longer rejects the stale document finding it was working on.
- A commit, push, or merge of an AI session whose launch records do not read is now refused with a code and the next step instead of running unchecked.
- A document an agent read with its long lines cut short is no longer counted as not read; it is reported as unknown.
- A failed check still becomes a lesson when the GitHub request limit is reached while its reason is read, and commits whose checks never end are read less often.
- A line that a commit only moved is no longer sent back to the agent as a newly written owner rule break.
- A refused work change keeps its own error when its words cannot be taken back, and names the records they stayed with.
- A reviewer that already approved a merged commit in another work record is no longer given a second review of it, and the call names that approval with its record.
- An agent at rest starts work handed to it at once, with the words given in --message, instead of waiting for the sender's turn to end.
- An assignment claim whose owner-rule check cannot finish is now refused with its code and next step instead of going ahead unchecked.
- Answer over the core link what adding a project did with its provider hooks, and undo it there with project.hooks.undo.
- Background document upkeep now asks and reviews one stale document finding in a single reserved turn, so a finding of several pages settles before its sources change.
- Checks that failed on pushed commits become their agent's lessons even when a team pushes many commits a day.
- Command failures print their fixed code first, and the usage only follows a wrong command line.
- Finish knowledge maintenance in a repository that committed its generated pages, and name the check that stopped the last stage.
- Judge the words a turn writes after any Stop check holds it, so they no longer end the turn unchecked and unnoted
- Keep the list of conversations open in app versions through 0.27.24 when the core gains a command: names added since then travel in a list of their own
- Keep the words of a work change when the same agent sends overlapping lervo work commands, and refuse with work_busy when a change waits too long for its turn.
- Knowledge recovery finishes after a write was cut off before a document's original moved, also when the write kept the same bytes. Before, it ended with knowledge_rollback_failed each time.
- Lervo searches the repository for text a rule's scope leaves out and shows the check where it occurs, so an owner rule reaches areas whose names do not show the work it governs. Scopes of paths decided before are decided once more.
- lervo terminal hook-times now shows where the time of a tool hook's run went: per handler and per band of the run's time, the mean time of each named step and the time in no named step.
- Let a round of background knowledge work finish once it has begun, so a slow repository scan no longer makes a busy Mac throw the round away and start it again.
- Let any current document that names a file govern it in whatever folder it stands, and show in a knowledge query which documents name a target file without governing it, with the reason
- Name the canonical documents that name a file, in a knowledge query's answer and at the first call of a context that reads or writes the file, so an agent can read them before the edit
- Owner orders that agents must follow each time are kept as rules, also about one screen, and a choice that settles how one thing looks is not made a rule
- Record whether a rule delivery went to the session's own context or to a subagent's, and say how a broken rule had reached the session without counting what only a subagent received
- Refresh the document relation web with one index assembly and a cheaper role check, and read only its revision where that is enough
- Say in the session host contract that an image not found has a reason when it was sent and could not be kept.
- Say with a code that an exited session's changes were not checked when Lervo has no check for its provider, instead of ending as if there was nothing to check.
- The context server writes its hook times at most once every 10 seconds instead of rewriting the whole file after every answer.
- The notices about unjudged turns and assignments left open keep their words, which now stand in one place in the code
- The turn-end document check reads only documents written since the stored relation web, instead of reading every living document again.
- Tool calls pick an agent's memory without comparing their paths with other agents' entries
- Undo a finished effect only after its owner hold is recorded, finish an undo that was cut off when it runs again, and refuse a finished one with backup_already_restored.
