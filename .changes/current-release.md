<!-- lervo-release package="@lervo/cli" version="0.75.1" schema="1" -->

## What's changed

- A parked owner rule records the layout it met after an earlier rule in the same pass landed, and an upgrade that changes the layout evaluator retries every parked rule once.
- Hold knowledge publication merges while a CLI release is in flight on the base, read from the repository on every host: an open release candidate or release-labeled pull request, or a prepared release merge without its v tag. An unreadable signal waits instead of merging.
- Name the field that a refused workstream start draft failed, and document the fields a start draft carries.
- Reinstalling an unchanged Node runtime no longer touches its files, so a history move stops refusing the services that run from that runtime as unknown code.
- Report Claude Code Read, Grep, and Glob counts only as the provider's structured result states them.
