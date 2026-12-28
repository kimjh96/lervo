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
2. **Outdated words beside a useful part are marked, not rested.** The new verdict is `partly`. As before, one answer only raises a doubt. The words are marked when a second, separate answer finds the whole lesson `changed`, or names words of which one set holds all of the other. The fewer words are marked, since those are what both found. Two answers whose words are different, or share only an edge, mark nothing.
3. **The marks go with the lesson.** The entry keeps its text. `outdatedParts` holds, for each mark, the words, what shows it, and when. Another part found later is marked beside the earlier ones, never over them, and words that are marked already raise no doubt again. Every delivery of the entry says after its subject which words are no longer so, and names the file or record that shows it. `recall` says the same.
4. **A mark comes off** when the agent records the subject again, or when two separate answers find it wrong. The question about a lesson with marks shows each one and what showed it, and asks which of them are wrong now: the change was taken back, or the words only tell what was done or found at that time. It also gives the lines around the lesson's names when none came or went, since those are what shows that a change was taken back. That the material no longer holds what showed a mark takes nothing off. A lesson without marks gets the question as before, with no word about marks.
5. **A marked lesson does not rise to the team** until its agent writes it anew.
6. **A mark is not a new writing.** Every version Lervo writes to mark an entry keeps `writtenAt`, the time an agent wrote the words. The ground is compared with that time. So are the order of judged lessons and whether feedback came after a lesson, and a text kept beside another session's carries that time and its marks. The mark and that time are no part of what the check against owner rules asks about, so marking an entry asks nothing there.

## What it is expected to do

The shipped question, answer check, and two-answer rule ran on 2026-12-29 over the sets of ADR-1071, one run each:

| Set                                                      | Asked | Rested | Marked |
| -------------------------------------------------------- | ----- | ------ | ------ |
| The sample of ADR-1071, live entries                     | 119   | 7      | 16     |
| Entries before their own commit had landed               | 60    | 8      | 0      |
| The same 60, once it had landed                          | 60    | 9      | 25     |
| Made-up scenes with one outdated part, 3 scenes, 4 times | 12    | 0      | 12     |
| Made-up scenes with none, 2 scenes, 4 times              | 8     | 0      | 2      |

- **Of the 9 the reference found out of date,** 3 rest, 4 are marked, and 2 are given as they were. For one of the 2, the lines that show the change are older than the entry, and ADR-1071 takes no evidence from those. For the other, the two answers named different words, so no words were what both found.
- **The 16 marks were read by one agent.** In 14, a later commit, line, or ended work record says that the words are no longer so. 2 stand on words that tell what happened then ("failed once in an earlier run", a count that was too high) and are no less true now. The 2 marks in the scenes without an outdated part are of the same kind.
- **The 25 marks after landing** were read the same way. Each names a fault that the change which followed fixed. That is the common case: a review's finding is delivered long after the fix.
- **The run took 145 calls for the 119,** where ADR-1071 took 132 for 120. The difference is second answers.
- **Taking marks off** was asked on the 41 marked lessons of the first and third set, twice each. While their ground stood as it was, both answers took off 0 of the 41 marks, and one answer 1. For 25 whose shown file existed when the lesson was written, every change to that file since was made up as taken back: both answers took off 18, one alone 0, and 7 marks stayed because the material did not show the words again.
- The question has no exact answer. An earlier wording rested 5 of the 119 and marked 5, because it read a fixed fault as history. So a share of the marks may differ from run to run; how large it is was not measured.

## Consequences

- An agent who receives a marked lesson sees its words and the note, and decides. Nothing is removed from the text.
- Two answers that name different outdated words mark neither, though both may be right. The lesson is asked about again only when its ground moves.
- A mark stays while the material does not settle it. A lesson whose words are so again, but whose file shows no line with a name the lesson uses, keeps a wrong mark until its agent writes it anew. The 2 marks on words about the past stayed too.
- Judging a marked lesson can take a second call when a mark is doubted. Finding only what is marked already takes one call, where it took two.
- A mark on words that only tell of the past costs one line in a delivery and withholds the lesson from the team. In the sample that is 2 of 119.
- Entries that were held and released before this change carry no `writtenAt`: 2 in lervo and 10 in the second project on 2026-12-29. They are compared with their release, as before, until their lines move again.
- An earlier build reads a marked entry without the note. Reverting the commit stops the questions, and marks already written stay without effect.

## Alternatives

- **Rest the lesson.** It loses the useful part. ADR-1071 rejected it on the same sample.
- **Let a model rewrite the lesson.** A generated text would stand under the agent's name with nobody having checked it.
- **Tell the agent to rewrite it.** The agent is mostly at other work by then, and until it does, the lesson goes on being given as it was.
- **Take a mark off when what showed it left the material.** This was the first form, and Nari's review found it wrong both ways. A commit subject stays in the material after its change is taken back, so a true sentence stayed marked. Eight later commits push the subject out while the code still says otherwise, so one `keep` took a right mark off. 13 of the 16 marks of the sample rest on a commit subject or ended work.
- **Mark on one answer.** In the sample, the second answer did not find the same in 3 of the 26 doubts.

## Verification

- `packages/repository-knowledge/test/agent-memory-ground.test.ts`: which words count, what two answers agree on, and what is asked about marks.
- `packages/repository-knowledge-runtime/test/agent-memory-ground.test.ts`: marking, a second part beside the first, a mark that comes off after its change was taken back, one that stays when eight later commits push out what showed it, no second version for the same words, and an entry held and released that is still compared with when it was written.
- `packages/repository-knowledge/test/agent-memory-delivery.test.ts` and `packages/repository-knowledge-runtime/test/agent-memory-effects.test.ts`: the note, a text kept beside another, the order of judged lessons, and feedback on a marked lesson.
- `packages/repository-knowledge-runtime/test/agent-memory-remarked.test.ts`: `writtenAt` over any number of marks, no new question against owner rules, and no rise to the team. The tests for the check against canon, retirement, and reverts each cover their own mark.
- 34 planted defects each failed one of these.
- On the installed build, not measured yet: how many entries are marked, unmarked, and rested in a day, how many marks are wrong when read, and the share out of date without a mark in a new sample drawn the same way.
