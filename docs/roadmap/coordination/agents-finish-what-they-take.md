# Agents finish what they take

Status: `active`
As of: 2026-12-02

This roadmap delivers parts 1 and 2 of [ADR-0696](../../decisions/coordination/conversations/agent-organization/0696-let-agents-finish-what-they-take-without-being-woken.md). An agent no longer ends a turn on work it can do now, and the event it waits on becomes its next turn, so the owner and the product owner stop being the wake-up mechanism. [Agent commitments and the Stop gate](../../specifications/knowledge/knowledge-store/agent-commitments.md) and [commitment waits](../../specifications/knowledge/knowledge-store/commitment-waits.md) state the rules. Part 3, one session per task, follows as its own roadmap entry once it is planned.

## Completion rule

A part is complete only when the owner can observe it in installed use, as the [core outcomes](../../product/vision/core-outcomes.md) require: it is released with the CLI, upgraded on the owner's Mac, and seen in a real conversation. A merged pull request or passing tests alone do not complete it.

## Part 1: the Stop gate

Juno, PR 908.

- [ ] A turn whose agent holds an actionable commitment is refused and names each such commitment. The fourth `Stop` in the turn ends it and records `agent.commitment.unfinished`, which the conversation's lead sees.
- [ ] A commitment that waits on an event does not block the turn. Each `Stop` the gate allows names every unchecked wait and its reason.
- [ ] Below event schema 21 the gate records nothing and lets the turn end. A store it cannot read, or launch records that do not read, end the turn with `agent.commitment.gate_unchecked`, never a silent pass.
- [ ] `lervo agent commitment done`, `wait`, and `hand` take effect within the turn: the gate refuses before them and lets the turn end after them. A commitment whose merge already landed closes as a result instead of being refused.
- [ ] A hand-off keeps the giver's `closesOn` and `waitsOn` with the same `since`. Repeated hand-offs produce no risen entry, and a hand-off onto a different commitment of the receiver on the same subject is refused with `commitment_subject_taken`.
- [ ] A commitment captured after its turn's `Stop`, with nothing to wait on, wakes its holder once per item version, unless a turn of the holder runs. The woken turn's gate refuses it; `withdraw` closes one capture got wrong. The wake is delivered first and recorded after; a record that cannot be written raises `commitment_wake_unrecorded` until it is, and a wake no session takes raises `commitment_delivery_failed` past 8 attempts and is never dropped (`pli_4cf0548c`).

## Part 2: waking without GitHub

Haru, [ADR-0699](../../decisions/coordination/conversations/agent-organization/0699-wake-agents-from-lervo-not-from-github.md) (`pli_23bbf0bb`). It replaces the GitHub waits of PR 923.

- [ ] Lervo asks GitHub nothing to wake an agent, takes no wait on a pull request, its checks, a review, or a tag, and adds no hook around shell calls.
- [ ] A wait for a teammate's answer ends when that teammate's message was delivered (`pli_9066255d55d9fa0f682e18c2`).
- [ ] A wait CLI 0.80.0 stored on GitHub is kept for ADR-0700 to move, and wakes no one.
- [ ] The check every 10 minutes and the one at a turn's end ask GitHub nothing.
- [ ] After the upgrade, a repository's provider settings hold no `--observe` handler, and the user's own handlers are unchanged.
- [ ] Session start names each wait as happened, waiting, unchecked with its reason, or no longer watched, from the same wait function as the gate.

## Open follow-ups

- `pli_5162d5bdff93792bc09a9957`: fold the wake line into the batch turn's text.
