<!-- lervo-release package="@lervo/cli" version="0.102.7" schema="1" -->

## What's changed

- A core the app no longer asks for the turns hears turns.unwatch, stops looking at the records, and logs no work_call_given for calls the app drops; it still judges turn ends.
- A knowledge cycle that waits for the base branch now keeps what its owner-turn work did, so the host log shows the agent memory read there too
- A knowledge query after an edit reads again only the concept files and publications whose stamps moved and stores again only the corpus shards the edit touched, instead of reading every concept and publication and storing the whole corpus.
- A knowledge query reads the verification and execution evidence window apart from its repository scan, so a moving window no longer prepares the whole corpus again, and it reads the window's member span from both ends of its index.
- A knowledge query whose carried execution window or anchor fails for a reason other than a held lock or an unusable file now fails with that error; a window file of another build gets new tables in place.
- Hooks no longer reread every knowledge version since the every-action rule set was built: a hook that finds the set current moves its position past the versions it read.
- Keep a failed turn settlement run for the attention report instead of swallowing it
- The check that a turn changed paths without consulting the canon that names them is kept per provider session, so a prompt shows only its own session's last turn and another session's Stop no longer replaces or clears it
- The work room's kept default-branch answers are also dropped when the shallow boundary or the grafts file changes, so a clone made shallow or a graft no longer leaves a commit reported as held
- Work call traces say each change of a call's outcome with how long it waited and the outcome before, and say why a call a look leaves out is no longer pending
