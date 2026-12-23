<!-- lervo-release package="@lervo/cli" version="0.105.6" schema="1" -->

## What's changed

- A commit is checked for the documents it affects without waiting for another process that writes the Lervo store, and finding a checkout no longer rereads every removed conversation workspace.
- A commit's document check reads only the part of the relation web its paths touch, names the step that ran out of time, and clears a commit's miss once the turn end covers it.
- A shell command that only reads is no longer held for the rules for editing. Lervo reads from the checkout which files a command wrote, brings the rules for them afterwards, and holds a commit until they have arrived.
- Answer attention.read with what only a person can solve, so the application can show it
- Before an automatic rollback, the host follower asks the previous CLI whether it reads every repository; if not, the failed release stays active and the status names the repositories and the next step.
- Check document freshness for a turn that moves to another worktree, in the checkout it began in and the one it ends in, instead of recording the turn as unchecked.
- Creating or claiming an assignment waits up to 3 seconds for a workforce lock another writer holds, instead of ending workforce_busy after eight quick tries.
- Keep an answer Git or another process already gave when Lervo was blocked past that call's time limit, instead of reading it as empty
- Keep the record of a commit Lervo could not check when one command switches branches and commits, in repositories without Lervo's commit hook.
- Repository health no longer reports a lasting freshness gap for commit and turn-end document checks missed more than a day ago; it still counts them, keeps the gap for ranges no later check covers, and says when the last resident check could not finish
- When an agent makes a work record wait for another record after a time or program wait it handed Lervo has ended, Lervo no longer calls the agent for the old end.
