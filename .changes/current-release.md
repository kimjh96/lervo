<!-- lervo-release package="@lervo/cli" version="0.105.15" schema="1" -->

## What's changed

- Add an opt-in trial that holds an agent's commits, pushes, and work record changes once, so the agent reads the step against its lessons before it runs.
- Keep a failed check as a lesson as soon as a job failed, instead of up to a day later while a posted result stays open.
- Keep a page that a person saves while Lervo rewrites the generated knowledge pages, also when that rewrite fails.
- Keep the ignore rule for generated knowledge pages in their own folder, so knowledge maintenance no longer waits on a repository's own .gitignore
- Record the background knowledge status again ten minutes after a file change discarded it, instead of an hour later, and replace a record whose time lies in the future.
- Refuse a push to another conversation's branch when it is written as heads/<name>, the short form Git sends to that branch
