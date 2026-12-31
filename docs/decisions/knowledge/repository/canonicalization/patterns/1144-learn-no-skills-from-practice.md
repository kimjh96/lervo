# ADR-1144: Learn no skills from practice

Status: `accepted`
Decision date: 2026-12-30
Supersedes: [ADR-0543](0543-learn-portable-skills-from-practice-in-the-knowledge-resident.md)
Amends: [ADR-0458](../../../../execution/orchestration/improvement/0458-learn-from-single-observations-and-run-standing-autonomy.md) (no portable skill from an observation), [ADR-0467](../../../documents/0467-capture-owner-turns-semantically-in-the-knowledge-resident.md) (capture input and output), [ADR-0687](../../../store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md) (no skill Lervo learned moves or is written), [ADR-0693](../../../store/0693-keep-agent-memory-as-merged-entries-in-the-knowledge-store.md) (a procedure is not handed to skill learning)
Related: [ADR-0533](0533-remove-the-development-pattern-pipeline.md), [ADR-0726](../../../store/0726-let-each-agent-keep-what-it-learned-at-the-moment-it-learned-it.md), `pli_a67a75b7`

## Context

ADR-0543 was to learn reusable procedures from what agents did: the resident kept a record of each turn, drafted a skill from a verified one, had another agent review it, and wrote it. By 2026-12-29 the installed product had observed 45,801 turns in ten repositories. It had made no candidate and no skill.

Six things in the code stopped it, and each alone was enough for most turns:

1. A command joined with `;`, `&&`, or a pipe was not read as a verification. Agents write nearly all commands that way.
2. The catalog of rules and skills to compare with was over the 32 KiB bound in five of eight repositories.
3. The check for private text refused paths of 40 characters or more, so it refused the catalog of seven repositories.
4. One skill over 8 KiB made the whole catalog incomplete.
5. Of 6,117 kept steps, 2,899 (47%) said only `cd`.
6. One failed step left a turn out. Of 20 turns that ended verified, 14 had one.

Before repairing six things, we measured what a working pipeline would give. We took 20 of the 176 turns of three days whose last verification passed, and ran them through the same prompts by hand:

| Question                                                        | Result                                                                            |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Turns that gave a procedure from the names of commands          | 3 of 20                                                                           |
| The same with the commands and their output, which 0543 forbids | 13 of 20                                                                          |
| Drafts the reviewer accepted                                    | 15 of 16, one procedure twice under two names                                     |
| Tokens for one draft and its review                             | 78,000 to 116,000, against 120,000 a day for all of skill learning                |
| Items of 13 skills that a plan without the skill already held   | 91 of 160 (57%)                                                                   |
| Items that were facts of the repository                         | 17 of 160 (11%), 7 of them in one skill                                           |
| Times an agent called any skill                                 | 3 in 14 days over 115 sessions, all of them the release skill that a person wrote |

So the safe form gives almost nothing. The form that gives procedures sends the text of commands to a provider, and most of what comes back is what the model already does.

The pipeline also cost something each day. Unverified work went along with the assessment of an owner's words, and its result was dropped every time.

## Decision

1. **Lervo learns no skills.** The observation of work, its assessment, drafts, reviews, budget, usage re-evaluation, and the workers for them are removed.
2. **An owner's words are assessed without the work before them.** The request has no `untrustedPrecedingWork` and no `practiceWritingContract`, and the answer has no `practice`. Everything else in the request, the instruction, and the answer's contract stays as it was. An assessment kept by an earlier release still reads.
3. **These stay:**
   - skills that people write, and their loading by providers;
   - the observation of which skills a turn used ([ADR-0542](../../../../execution/grounding/0542-observe-native-skill-use-instead-of-repeating-skill-disclosure.md));
   - the lessons agents write down (ADR-0726);
   - the schemas of the events skill learning recorded, so an old event store reads in full;
   - the `learned_skill` kind of the store and `lervo knowledge skills`. No store holds one, but a store could, and restoring a move writes it back.
4. **A skill file is a person's.** The move to the store no longer looks for skills Lervo wrote. A procedure that agents keep repeating is still named to the owner, who can write it as a skill.
5. **The kept records stay where they are.** On 2026-12-30T14:10Z ten repositories held 453 records of observed work: `axli` 128, `axli-lab-1` 128, `lervo` 127, `flemo` 67, `argo` 3, and none in the other five. None is verified, and there is no candidate, evidence, or generated skill beside them. All 453 are kept with this reason: nothing reads them, they hold no lesson anyone reviewed, and deleting what was collected is not needed to stop collecting. Up to the install a resident still adds and drops records within the old bound of 128 per repository; from then on nothing writes the file `.lervo/state/knowledge/practice/state.json`. An upgrade does not delete it. Counted again on 2026-12-31T01:00Z, before that install, the ten held 441: `axli` 128, `axli-lab-1` 128, `lervo` 127, `flemo` 58, `argo` none. Outside them, files under `~/orca` hold 256 (`lervo` 128, `axli-lab-1` 128) and a trial folder of release 0.50 holds 42. These are kept too, for the same reason; no record moves and none is deferred.

## When to open this again

We did not measure whether a learned skill makes work better. We measured only what the pipeline produced, what it cost, and how often a skill is called. Codex turns were not in the sample, and one model graded each item once.

Open this again when a measurement on real turns shows both:

- a form that sends no command text and gives procedures that hold mostly what only the repository knows;
- agents calling skills often enough to notice a new one.

## What it changes in rule learning

The same call learns owner rules, so we asked it about the same real owner turns before and after, on 2026-12-30 with `claude-opus-5-6` and the catalogs of `lervo` and `axli`. The request before carried a kept record of work, as it does when one is found; the records were not the turns' own.

| Sample                                                       | Same class, disposition, and conflict before and after |
| ------------------------------------------------------------ | ------------------------------------------------------ |
| 24 turns, 14 of them with words such as "always" or "do not" | 23 of 24                                               |
| 36 more turns with such words                                | 36 of 36                                               |

Seven of the 60 stated a rule or a correction, and all seven were read alike. The one that differs is an owner's refusal of a single proposal. Before, it was no decision in 7 of 7 calls; after, it was a decision in 5 of 6. Without the work, the old request read it as one in 1 of 6. So a refusal near that line can now be written down where it was not, and the independent check still stands between it and a rule. Two calls of the old request differed from each other in which rule already covers a turn (1 of 24) and in the number of planned items (6 of 24); before and after differed in the number of planned items in 4 of 24.

A call reads 45,700 tokens instead of 50,300 (9% fewer) when a record would have gone with it.

## Alternatives not taken

- **Repair the six stops.** The trial is what a repaired pipeline would give.
- **Send the commands and their output.** It gave four times as many procedures, but 57% of their items were already in a plan made without them, and command text can hold what must not leave the Mac.
- **Leave it off behind a setting.** Its code took part in the owner-turn assessment, the resident's schedule, and the move to the store, so every change there would still have to keep it working.

## Consequences

- A resident turn has no `practice` step, and the timer no longer wakes it for work nobody assessed.
- Workers named `Practice …` that an earlier release hired are still recognized as Lervo's own, and are retired with the delegation they belong to.
- An earlier release that is installed again finds its records and goes on.

## Code

- `packages/repository-knowledge/src/instruction-capture-contract.ts`, `packages/repository-knowledge/src/instruction-capture-request.ts`, `packages/repository-knowledge-runtime/src/instruction-capture-inputs.ts`, `packages/repository-knowledge-runtime/src/instruction-capture-rule-tokens.ts`, and `packages/repository-knowledge-runtime/src/instruction-capture-stage.ts`: the assessment without preceding work.
- `packages/repository-knowledge-runtime/src/terminal-turn-steps.ts` and `packages/repository-knowledge-runtime/src/terminal-turn-step-result.ts`: the checks of a turn, which `packages/repository-knowledge-runtime/src/agent-memory-turn.ts` reads.
- `packages/repository-knowledge/src/private-text.ts`: private text left out of a planned item's title.
- `packages/repository-knowledge-runtime/src/cycle-step-order.ts`, `packages/repository-knowledge-runtime/src/cycle-steps.ts`, `packages/repository-knowledge-runtime/src/resident-local-wake.ts`, and `packages/repository-knowledge-runtime/src/non-owner-cycle.ts`: the resident's steps and wakes.
- `packages/repository-knowledge/src/knowledge-store-migration-inventory.ts` and `packages/repository-knowledge-runtime/src/knowledge-store-migration-planning.ts`: a move that leaves skills in the repository. `packages/repository-knowledge-runtime/src/normalization-protected-paths.ts` keeps upkeep away from them.
- `packages/repository-knowledge-runtime/src/convergence-roster.ts`: the workers named `Practice …`.
- `packages/repository-knowledge-runtime/src/effect-checkpoint.ts`, `packages/repository-knowledge-runtime/src/freshness-commit.ts`, `packages/repository-knowledge-runtime/src/knowledge-store-events.ts`, and `packages/repository-knowledge-runtime/src/resident-authored-events.ts`: the parts only a learned skill used are gone.

## Verification

- `packages/repository-knowledge/test/instruction-capture-contract.test.ts`: the request's fields, and an assessment kept with a `practice`.
- `packages/repository-knowledge-runtime/test/knowledge-store-migration-restore.test.ts`: a skill stays in the repository when the knowledge moves, and a skill an earlier release moved goes back.
- `packages/repository-knowledge-runtime/test/terminal-turn-steps.test.ts` and `packages/repository-knowledge/test/private-text.test.ts`: the kept parts, with the cases they had.
- After release and install: the number of assessments, what they learned, and their tokens, beside the days before; and the records' file unchanged.
