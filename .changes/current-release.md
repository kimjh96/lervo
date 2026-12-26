<!-- lervo-release package="@lervo/cli" version="0.106.3" schema="1" -->

## What's changed

- `lervo work list` leaves out a problem its reviewer later approved, and a review of what landed names a range only when the approved commit is in the landed head's history.
- A turn whose conversation, claims, or deadline Lervo could not check is no longer taken as checked: the turn's end names the conflicts or says why it is unverified.
- Check agents' lessons against the owner rules at the pace of the answers, instead of one call every 30 seconds
- Cleaning up what killed writes and old agent turns left no longer follows a symbolic link out of the repository, removes only Lervo's own files, and reports a failure as an attention item without stopping the capture cycle.
- Decide in one place that a record of unchecked turns that does not read is shown as unknown
- Health counts every changing turn of the last seven days instead of only the newest 500, and says how far back its turn checks reach while that is less than seven days.
- In a shallow clone, the request to review what landed says Git gave no answer instead of saying the approved commit is not in its history
- Keep a private knowledge record that does not read aside, and name it, instead of starting over it
- Keep an owner message queued when the provider could not be prepared to read it, instead of counting a failed attempt; three of those dropped the message
- Keep Lervo's private records whole when they cannot be read: the governance checks and the learned-notice cursor are moved aside and named instead of being written over, and an outcome that could not be kept is named in the cycle's log.
- Keep the freshness cycle's records, the terminal skill queue and the document classifier's verdicts whole when they do not read, show why, and list the ones kept in the knowledge store view.
- lervo work list shows the kept reason of every problem given since the caller last answered the record, through waits and steps given under it, in text and --json, and says when the host lost it.
- Mark the answer a Stop hook held, so the words an agent adds after it can be told from the answer, and ask a held turn for one short closing line instead of silence.
- Name a decision record that still says proposed when its code is pushed or merged.
- One owner message no longer becomes two rules when an agent submits a rule and the background reads the same message.
- Open the project's storage and a session's delivery state with fewer file checks, so every hook repeats less work
- Run knowledge upkeep in a project whose Lervo setup nobody committed, instead of stopping until someone commits it
- Show why reading the skills of finished turns stopped, and say truthfully when an unreadable freshness file is kept aside
- Stop reporting a backup that another Lervo command released during the shrinking pass as a backup that failed to shrink; a backup that is still in place and fails keeps its code in the notice.
- Try having an agent record each duty of a rule or lesson, with its evidence, before its next step: `lervo knowledge duties start --days <1-14>` starts the trial, and half of its turns are left as they were.
- While a duty check trial runs, an answer that went out before its place was recorded gives the place back in both halves of the trial, so both halves count the same places.
