<!-- lervo-release package="@lervo/cli" version="0.102.0" schema="1" -->

## What's changed

- A call judged at a turn end now goes out in the same ordered step, so a stop the owner presses after that end can no longer hold the agent between the judgment and the hand-out
- A new work call now reaches an agent's running turn even while an earlier turn of that agent waits on a held end, and the core logs why each call did or did not go out (work_call_given, work_call_held with its reason) once per record revision
- A transcript mark naming a line longer than a read holds, or made by another reader version, reads as lost without reading the line; a transcript file opens only when its first line is read; and a forgotten page cursor closes its file.
- A transcript read after a mark whose lines no longer end as they did finds it lost after reading at most the checked end of each line, and a whole read hashes only the lines a mark names.
- A transcript read from a time finds its start by halving byte offsets, so finding a start days back no longer decodes every later line of a large Claude transcript.
- A turn end whose pushed heads could not be read now logs work_turn_pushes_unknown with the error and keeps the marker for the next end, instead of reading as a turn that pushed nothing.
- A turn for no record now counts the commits it made for work it was told about, so that work stays with its worker instead of going back to its requester a turn early.
- A waiting upgrade now abandons background knowledge discovery while it reads the repository, so a long scan no longer holds the host until the upgrade's 15-minute wait expires; the cycle yields with knowledge_cycle_yielded_to_upgrade
- A work call whose look fails is now logged with its error (work_call_held reason=failed), a look that fails before any call is logged as work_look_failed, and the look goes on with the other calls and repositories instead of holding them back without a line
- A work ledger fold that cannot be kept no longer fails the read, and the owner attention names the repository and why until one is kept
- A write or action denied for its owner rules carries as many as the provider's answer holds, so it is repeated fewer times (ADR-0823).
- An owner's message is taken as given to its agent only when the agent's transcript shows it, so one whose process ended unread calls nobody and is shown to the owner, and a message sent while a Claude Code turn ran reads back as the owner's message.
- An owner's message that joined its agent's running turn and was never read before the process ended calls nobody, even after that turn's end gave its record again.
- Count whole terminal hook times per day in the context server from the hook process start (launcher 11), and report each kind's p50 and p95 with lervo terminal hook-times, judging the tool p95 against 200 ms and saying unknown while a file is unreadable.
- End a session's late turn-end stretch when its process exits, so a resumed session is told of a late end again and the resident core keeps no entry for exited sessions.
- lervo upgrade keeps each repository's work ledger fold with the installed code, so the first work command after an install reads on from it instead of every work event
- Offer a running turn the end of any wait on its agent's work, handed or Lervo's own, instead of holding it until the turn ends.
- One-shot work commands start from a work ledger fold kept beside the store and read only the work events after it, instead of every work event
- Print nothing from a provider hook that has no answer, so Claude Code stops storing an empty hook result on every tool call.
- Read a held message and a work call's words back from a bounded start, never from a transcript's first line.
- Tell a work call at the turn's next tool call when the hook that took it answered without it, instead of only after the turn.
- The core advertises transcript.resume: a read's last page carries the mark of its latest settled point, a read after a mark gives only what follows it, and a mark the transcript no longer holds answers afterLost.
- The core no longer logs a call as given when the agent's unsaved stop holds it; it logs work_call_held reason=stop_unsaved, so the diagnostic matches the turns that started
- The operating attention report names a knowledge store whose ledger fold could not be kept beside it, with the reason, the bytes or the file system code, and the event it had read to, so every Git-hook gate folding the whole store again is no longer silent.
- The terminal context server reads a hook's whole time against a wall clock it is given, so the time it notes at a run limit no longer depends on when the process clock ticks
- When Lervo cannot read what a worker committed, the resident log says why with work_turn_commits_unknown, and work sent up at such an end tells its requester that Lervo could not read the worker's last turn, not that the worker stopped without a result.
- With an ADE that carries the conversation, a resting agent past a 256 MiB provider transcript starts a new session that continues it; the old transcript and its directory go later.
- Work commands start from the work ledger fold kept as rows and read only the records they show or change, so a start no longer grows with every record and a large ledger keeps a fold; the tool-call hook and turn judgment read only records changed since
