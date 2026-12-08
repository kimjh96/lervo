<!-- lervo-release package="@lervo/cli" version="0.97.0" schema="1" -->

## What's changed

- A forge denial no longer refuses a repository script that lervo work wait --run runs, such as the release wait: the words after lervo's -- are the command it runs, not files it writes. A script the same call writes is still refused.
- A terminal hook's repository_snapshot stage now records whether its capture started cold, with no file hashes to reuse, or warm, instead of always unknown, including a capture that then runs out of time.
- A work call no longer waits on a later turn of the agent that last changed its record: only a turn that ran when the change was written, or one whose start Lervo did not see, holds the call.
- A work record lands by the heads its agent pushed, however its pull request merged: the pre-push hook names each pushed head, and the turn-end hold that read the merge command is removed.
- An approval of a later commit the default branch holds that carries a result now covers it at a look as at lervo work done, so landing an approved fix on top of a result no longer gives its reviewer a review of what landed.
- Fold the work ledger before a work move takes the event store write lock, so a new process no longer holds the lock past the other writers' busy timeout and a turn end is recorded.
- Intake of an owner rule the store already holds now says why each older rule it did not name stayed in force: the reason recorded when the rule was stated, or rule_changed if that older rule was rewritten since.
- Lervo audits each agent turn for effects a denial should have refused, never reading the forge: it reruns the call-time check, reads a URL a post printed, and walks denied directories for changes a call names; attention names each miss and each turn not read whole.
- Merges are no longer refused or held for a release: the release-held and release-behind hooks, the release merge window, and the gh_pr_merge_release_held attention are removed, because CLI and ADE releases are now tagged at their approved head before they merge.
- Record a provider CLI identity check that did not finish after an admission probe as identity_check_unfinished, readable from event schema 26, instead of identity_changed.
- Run the macOS host follower and the context server it supervises at interactive priority, so hooks no longer starve at utility QoS on a busy host.
- The denial effect audit reads a script an earlier call of the turn wrote where a later call runs it, so a review posted through such a script is recorded as a miss.
- The resident no longer reports that its retention deadline came back in the past when a full cycle ends while a retention-only slice runs or has just started; that slice now arms the next retention deadline itself.
