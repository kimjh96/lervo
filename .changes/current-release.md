<!-- lervo-release package="@lervo/cli" version="0.96.0" schema="1" -->

## What's changed

- An owner rule captured while turns run is cross-checked in the cycle that assessed it, outside the foreground share spacing, so it no longer waits a second share with later owner messages queued behind it.
- Derive the enforcement profile of a newly stated owner rule while team turns run, and stop one rule whose calls keep waiting from holding back the others.
- lervo work and workspace start refuse work other than a review where it runs on Codex (a codex agent, or a conversation whose lead runs on Codex or cannot be read) when an owner rule's work_record point is deny codex_implementation, and record the refusal
- The knowledge host's cycle cost line names each owner-turn step in its own scope (instruction capture, rule scope, rule enforcement, turn judgment, rule report, rule repeats, agent memory), so the step that spends host CPU can be found.
