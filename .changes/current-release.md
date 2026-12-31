<!-- lervo-release package="@lervo/cli" version="0.111.10" schema="1" -->

## What's changed

- A knowledge inspection right after an edit keeps its scan, so the next one reads only what changed, and a scan with more than a tenth of its files changed is made in full.
- A lint and a knowledge inspection after an edit ask the kept scan only for the units that stored knowledge cites, instead of making every unit of the repository.
- A recorded knowledge lifecycle is no longer shown as current after a commit, reset, or checkout moved HEAD, or after a file that knowledge reads and the repository revision leaves out changed.
- Following a kept scan, an inspection and a lint read only the files that were added, removed, or renamed since, instead of scanning the repository in full.
- Record the knowledge lifecycle again in a repository whose generation manifest is larger than 512 KiB.
