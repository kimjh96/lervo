<!-- lervo-release package="@lervo/cli" version="0.102.1" schema="1" -->

## What's changed

- A Git-directory marker that is there but could not be listed or renamed no longer reads as none: a turn end logs work_turn_pushes_unknown and keeps it, and the Git and claim gates still decide the action and say the failed-open replay failed.
- A knowledge query whose preparation passes its deadline stops reading at its next check and stores no projection, so the command no longer keeps scanning after it prints.
- A waiting lervo upgrade no longer expires behind a resident knowledge cycle's freshness preparation or terminal skill observation; both now yield to it.
- Knowledge query names each preparation cache it could not store, such as one over the 128 MiB bound, by a fixed code instead of losing reuse with no record.
- lervo knowledge query names repository knowledge recommendations it could not prepare, with their code and next step, and still prints the applied owner instructions instead of failing the whole command; it exits 3 in that case
- lervo knowledge query no longer rereads files whose stat stamp is unchanged since the last query; it keeps each admitted file's reading in a rebuildable local cache.
- Let a change of the work records add no look while one waits to begin, so turn ends and the calls they start no longer wait behind one look per change.
- Managed and conversation operational search stop reading documents into the corpus once their retrieval deadline passes, instead of running until the search settles.
- The checkout's knowledge observer slot is now a lock the system releases when its holder stops, so a process stopped mid-start no longer blocks it and two observers never hold it at once.
- The CLI and the terminal hooks each keep their own work ledger fold file, so a hook's keep no longer clears the rows the core reads and a core start no longer records a reported call again.
- The pre-tool hook no longer drops a failed-open replay it could not finish: it still checks the call and tells the session once, after the call's rules, with knowledge_failed_open_replay_failed and the error's name and code.
