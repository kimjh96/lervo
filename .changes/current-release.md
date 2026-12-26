<!-- lervo-release package="@lervo/cli" version="0.106.3" schema="1" -->

## What's changed

- Keep an owner message queued when the provider could not be prepared to read it, instead of counting a failed attempt; three of those dropped the message
- lervo work list shows the kept reason of every problem given since the caller last answered the record, through waits and steps given under it, in text and --json, and says when the host lost it.
- Mark the answer a Stop hook held, so the words an agent adds after it can be told from the answer, and ask a held turn for one short closing line instead of silence.
- Stop reporting a backup that another Lervo command released during the shrinking pass as a backup that failed to shrink; a backup that is still in place and fails keeps its code in the notice.
- Try having an agent record each duty of a rule or lesson, with its evidence, before its next step: `lervo knowledge duties start --days <1-14>` starts the trial, and half of its turns are left as they were.
