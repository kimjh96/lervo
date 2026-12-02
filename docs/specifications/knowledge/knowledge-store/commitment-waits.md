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

## Withdrawing a commitment captured by mistake

`lervo agent commitment withdraw <item>` applies only to the caller's own open commitment whose current version Lervo captured from a turn. It writes a `decision` on the same subject whose text is exactly `Withdrawn: not a commitment.`, keeping the commitment's anchors and `closesOn` among its anchors. A commitment the agent recorded itself is refused with `agent_memory_withdrawal_refused`; it ends by `done`, `wait`, or `hand`. The store refuses a withdrawal in any other form with the same code.

## Verification

An agent that holds open commitments ends its turn every time, and no stored commitment changes. Every event of CLI 0.80.0 is refused by name, from the command and from `--waits-on`. A repeated hand-off after the giver's write failed leaves the receiver's commitment unchanged and writes the giver's `decision` with the receiver's first `recordedAt`. A hand-off to an agent holding a different commitment on the same subject is refused with `commitment_subject_taken`.
