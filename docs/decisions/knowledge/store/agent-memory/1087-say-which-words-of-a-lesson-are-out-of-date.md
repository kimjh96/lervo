# ADR-1087: Say which words of a lesson are out of date

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-1071](1071-judge-a-lesson-again-when-its-ground-changes.md) (decision 6: an entry with a part still of use is kept, and now its outdated words are marked; and what "since the entry" means after Lervo marked it)
Related: [ADR-0726](../0726-let-each-agent-keep-what-it-learned-at-the-moment-it-learned-it.md) (entries and their versions), [ADR-1062](1062-ask-about-a-contradiction-alone-before-it-holds-an-entry.md) (two answers before an effect), [agent memory ground](../../../../specifications/knowledge/knowledge-store/agent-memory-ground.md), pli_080ead2a2ad6ed505ff92f04, pli_f0953269569c9d553dd3067b

## Context

**A lesson is often out of date in part.** ADR-1071 puts a lesson to rest only when nothing in it is still of use. Of the 9 lessons its sample found out of date, that rule rested 4. The other 5 stayed in delivery with a fault that was since fixed, or a name that is gone, next to a cause or a way of checking that still holds. The agent who received one was not told which was which.

**Lervo's own marks hid changes.** An entry is compared with its lines as they stood when it was recorded. A hold against an owner rule, its release, and every other mark Lervo writes is a new version with a new `recordedAt`. So a lesson that was held for a week and then released was compared with the day of its release, and what changed in that week was never seen. Nari found this in the review of ADR-1071.

## Decision

1. **The answer names the outdated words.** The question asks for them first by content: a limit, a name, a place, a step, or a behavior that is another one now, or a fault the lesson tells as found and the material shows fixed. What was done, measured, or decided at that time stays so. The words are copied from the lesson, at most 200 characters, and count only when they stand in it and the evidence check of ADR-1071 holds.
2. **Outdated words beside a useful part are marked, not rested.** The new verdict is `partly`. As before, one answer only raises a doubt. The words are marked when a second, separate answer names words that overlap them, or finds the whole lesson `changed`. The fewer words are marked, since those are what both found. Two answers that name different words mark nothing.
3. **The mark goes with the lesson.** The entry keeps its text. `outdatedPart` holds the words, what shows it, and when. Every delivery of the entry says after its text that these words are no longer so, and names the file or record that shows it. `recall` says the same.
4. **A mark comes off** when the agent records the subject again, or when a later first answer keeps the lesson and the material no longer holds what showed the mark. While the material still holds it, one answer that misses the words does not undo what two found.
5. **A marked lesson does not rise to the team** until its agent writes it anew.
6. **A mark is not a new writing.** Every version Lervo writes to mark an entry keeps `writtenAt`, the time an agent wrote the words. The ground is compared with that time. The mark and that time are no part of what the check against owner rules asks about, so marking an entry asks nothing there.

## What it is expected to do

The shipped question, answer check, and two-answer rule ran on 2026-12-29 over the sets of ADR-1071, one run each:

| Set                                                      | Asked | Rested | Marked |
| -------------------------------------------------------- | ----- | ------ | ------ |
| The sample of ADR-1071, live entries                     | 119   | 7      | 17     |
| Entries before their own commit had landed               | 60    | 8      | 0      |
| The same 60, once it had landed                          | 60    | 9      | 26     |
| Made-up scenes with one outdated part, 3 scenes, 4 times | 12    | 0      | 12     |
| Made-up scenes with none, 2 scenes, 4 times              | 8     | 0      | 2      |

- **Of the 9 the reference found out of date,** 3 rest, 5 are marked, and 1 is given as it was. For that one, the lines that show the change are older than the entry, and ADR-1071 takes no evidence from those.
- **The 17 marks were read by one agent.** In 15, a later commit, line, or ended work record says that the words are no longer so. 2 stand on words that tell what happened then ("failed once in an earlier run", a count that was too high) and are no less true now. The 2 marks in the scenes without an outdated part are of the same kind.
- **The 26 marks after landing** were read the same way. Each names a fault that the change which followed fixed. That is the common case: a review's finding is delivered long after the fix.
- **The run took 145 calls for the 119,** where ADR-1071 took 132 for 120. The difference is second answers.
- The question has no exact answer. An earlier wording rested 5 of the 119 and marked 5, because it read a fixed fault as history. So a share of the marks may differ from run to run; how large it is was not measured.

## Consequences

- An agent who receives a marked lesson sees its words and the note, and decides. Nothing is removed from the text.
- One mark is kept for each lesson. When two parts are out of date, the second is found only after the agent wrote the lesson anew.
- A mark on words that only tell of the past costs one line in a delivery and withholds the lesson from the team. In the sample that is 2 of 119.
- Entries that were held and released before this change carry no `writtenAt`: 2 in lervo and 10 in the second project on 2026-12-29. They are compared with their release, as before, until their lines move again.
- An earlier build reads a marked entry without the note. Reverting the commit stops the questions, and marks already written stay without effect.

## Alternatives

- **Rest the lesson.** It loses the useful part. ADR-1071 rejected it on the same sample.
- **Let a model rewrite the lesson.** A generated text would stand under the agent's name with nobody having checked it.
- **Tell the agent to rewrite it.** The agent is mostly at other work by then, and until it does, the lesson goes on being given as it was.
- **Mark on one answer.** In the sample, 2 of the 26 doubts were not confirmed by the second answer.

## Verification

- `packages/repository-knowledge/test/agent-memory-ground.test.ts`: which words count, and what two answers agree on.
- `packages/repository-knowledge-runtime/test/agent-memory-ground.test.ts`: marking, keeping, and taking off a mark, no second version for the same words, and an entry held and released that is still compared with when it was written.
- `packages/repository-knowledge-runtime/test/agent-memory-remarked.test.ts`: `writtenAt` over any number of marks, no new question against owner rules, and no rise to the team. The tests for the check against canon, retirement, and reverts each cover their own mark.
- 24 planted defects each failed one of these. Two of them did so only after a scene was added for them.
- On the installed build, not measured yet: how many entries are marked and rested in a day, how many marks are wrong when read, and the share out of date without a mark in a new sample drawn the same way.
