# Commitment waits

Status: `active`
As of: 2026-12-02

[ADR-0700](../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md) removed what this page described: waiting on GitHub, polling it, waking a commitment's holder, and the checks of a wait at a turn's end and at session start. This page says what is left until the stored commitments move to [work records](../work-records.md).

## A commitment captured after its turn

No new one is captured. A stored one wakes no one and stays stored; the move makes it a plan item nobody works on, marked as a guess.

## A wait

A commitment can name the teammate whose answer it waits for, `room_answered`. Nothing ends that wait, and nothing is refused over it. Session start shows it as `waiting on room_answered <agent>`.

## A wait Lervo no longer watches

CLI 0.80.0 could store a wait on `ci_completed`, `review_commented`, `pr_merged`, `pr_closed`, or `tag_published`. Lervo takes no new one: each is refused with `agent_memory_wait_retired`. A stored one stays as it is, and session start shows it as `waited on <event> <anchor>, no longer watched`.

## A withdrawn or handed-over commitment

CLI 0.80.0 could end a commitment with a `decision` whose text is `Withdrawn: not a commitment.` or `Handed to <agent ID>.` Those still read. Nothing writes them now.

## Verification

An agent that holds open commitments ends its turn every time, through the real hook, and no stored commitment changes. Every event of CLI 0.80.0 is refused by name, from `--waits-on`.
