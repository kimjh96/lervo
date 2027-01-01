# ADR-1028: Let a convergence round finish past the share of the slot

Status: `accepted`
Decision date: 2026-12-27
Amends: [ADR-0982](0982-bound-how-long-one-cycle-holds-the-slot-while-others-wait.md) (after 10 minutes no further step starts, a convergence stage included)
Amends: [ADR-0901](0901-give-way-before-a-convergence-turn-repeats-a-stage.md) (as ADR-0982 amended it)
Amended by: [ADR-1129](1129-begin-a-turn-with-the-step-that-has-waited-longest.md) (the first step of a turn does not ask for the share), [ADR-1205](slot/1205-give-the-questions-of-a-document-check-a-time-of-their-own.md) (every other step asks for the share: a reserved document check that ended its reading does not, for its own time)
Related: [ADR-0978](0978-let-convergence-finish-one-batch-in-a-turn.md), [ADR-0574](../../../distribution/0574-admit-upgrades-ahead-of-background-knowledge-cycles.md), `pli_518bab04`

## Context

ADR-0901 lets a convergence turn finish its round, because the early stages of a round are bound to the repository's present bytes and the next change discards them. ADR-0982 then ended a turn inside its round once the cycle had held the slot for 10 minutes while another repository waited. It expected convergence to be put off but not starved, and it counted only the steps before convergence. Convergence's own discovery was not counted.

The host log shows 21 cycles that gave way to a waiting repository in convergence, from the first one at 2026-12-26T19:29Z to 2026-12-27T06:18Z:

| Where the cycle ended                        | Cycles |
| -------------------------------------------- | -----: |
| Inside a round, before 20 minutes            |     15 |
| Inside a round or discovery, past 20 minutes |      4 |
| After an applied batch, before a new round   |      2 |

In `lervo`, discovery took 468 to 1,009 seconds in six of its nine such cycles. Four of the six then ran only the assessment and stopped before generation, the first stage that keeps something for a later turn. Two passed 20 minutes and ran no stage. In that time `lervo` applied a batch in 3 of 19 convergence turns, against 54 of 160 from 2026-12-24T01:55Z on. A paused provider refused 7 of the 19, so the limit is one cause and not the only one.

## Decision

**The 10-minute share does not end a round of convergence stages.** The round counts as one step: it may start only within the share, and once started it goes on. What still ends it:

- a waiting upgrade, between any two stages;
- the 20-minute bound while another repository waits, between any two stages. As before, no provider call starts past it, and a scan in flight is abandoned.

Before another round, a turn gives way as soon as any repository waits, as ADR-0901 decided. So the share needs no question of its own there. Every other step of a cycle still asks for the share, document upkeep after convergence included.

## Alternatives

- **Start the 10 minutes after discovery.** A cycle would then have two clocks, and the others' longest wait would grow by the length of a discovery.
- **Raise the share.** Every step would hold the slot longer, while only a cut round loses work.
- **Keep the early stages across a change of the repository.** They are bound to exact bytes on purpose, and discovery would still be paid again.
- **Make discovery faster first.** Its CPU time is about a sixth of its wall time, and what it waits for is not known. It is worth doing, but a slow discovery would still throw its round away.

## Consequences

- A hold can last up to the bound of ADR-0982 more often. The longest wait it allows does not change: 20 minutes, the provider call in flight, and a step that writes.
- Other repositories wait longer in the turns that used to be cut. How much is not known before an installed day.
- A round whose discovery alone passes 20 minutes is still lost.
- The debt also grows by new documents, about 100 in the day before this decision. This change alone may not make it fall.

## Verification

- `packages/repository-knowledge-runtime/test/convergence-moving-repository.test.ts`: another repository waits and a document is committed before every turn. A turn whose share is spent during its first stage still generates, reviews, and applies. One whose hold passes its bound there runs no further stage.
- `packages/repository-knowledge-runtime/test/long-stage-upgrade-yield.test.ts`: a spent share still starts no other step.
- `packages/repository-knowledge/test/knowledge-convergence-owner.test.ts`: which question ends a round and which one ends a turn before a new round.

`packages/repository-knowledge-runtime/src/worker-cycle-boundaries.ts` owns the two questions.

## Rollout

1. The change lands in one pull request and reaches the Mac with the next CLI release.
2. After one installed day the host log is read as above: turns cut inside a round, batches applied, the debt, and how long each repository waited for the slot. If the others wait clearly longer without more batches applied, this decision is reverted.
