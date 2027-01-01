# ADR-1196: Bring the owner rules a read had no room for with the next answers

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-0823](../0823-fill-a-denied-calls-answer-with-the-rules-it-selects.md) (a read's answer now carries more than 1,500 characters of rules), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md#what-a-read-left-out)
Related: [ADR-0729](../0729-narrow-owner-rules-to-the-actions-they-govern-and-check-the-conversation-language.md), [ADR-0886](0886-bring-the-rules-for-editing-at-proven-writes-and-before-the-commit.md), [ADR-1022](../../../execution/grounding/1022-name-the-documents-that-govern-a-file-before-it-is-edited.md), [ADR-1136](1136-let-a-program-lervo-does-not-read-run-while-rules-for-written-files-are-missing.md), `pli_137b259b`

## Context

A read brings the rules for its files in 1,500 characters and named the rest by ID. A rule that was only named came again only with a call its scope matched. A file changed by a program matches no call, so its rules could stay away until the commit.

That happened. In the day from 2026-12-30T14:42Z, 82 pairs of a commit and a rule for its files had no full text in the context, because of the character limit: 74 in axli (29 commits) and 8 in lervo (1 commit).

**The cause.** Of 96 answers that left such a rule out, 91 were answers to a read. The session kept no memory of what a read had left out, so nothing carried it on. In 56 of the 74 pairs of axli, more than three later calls were answered before the commit, 7 at the median.

ADR-1136 took back the hold that would have caught these commits, because it slowed each tool call. A fix may not add a hold or a look at the checkout.

## Decision

1. **The session remembers each rule a read left out** (`rulesLeftOut`, at most 128, the first left out first). It forgets them when the provider empties the context.
2. **The room an answer has left carries them, whole**, starting with the answer of the read itself. The call's own rules, its lessons, and the documents that name its files take their room first, as before. What does not fit waits for the next answer, and a shorter rule may pass a longer one. The 1,000 characters that the documents keep for other lines stay free here too.
3. **Any tool call brings them**, whatever its scope. They are context and never hold a call.
4. **A call held for its rules carries them in its reason**, so they come before the commit it holds. Its read is remembered as any other. A call held for something else, such as a change to acknowledge, carries none.
5. **An act that runs carries none**, such as a commit or a push. Lervo tells such a call of its documents and decisions after the rules are chosen, at a length not known by then. The rules wait for the next call, and nothing is lost by it, since an answer arrives after the act.
6. **A rule waits no longer** once the context received its current text by another way, once it is out of force, and once it applies to every action.
7. **The line that names left-out rules says that they come by themselves**, and still names the command that shows one at once.

A subagent has a list of its own, as it has a delivered set of its own. A prompt's answer names what it leaves out as before.

## What it costs

The recorded day was replayed with the rules' own lengths. The first column of numbers is the pairs that would still lack a rule.

| Way                                         | lervo, of 8 | axli, of 74 | Added characters a day, lervo | axli          |
| ------------------------------------------- | ----------- | ----------- | ----------------------------- | ------------- |
| A read takes all it selects, up to 9,000    | 0           | 24          | 568,974                       | 917,414       |
| Next answers, 1,500 characters each         | 6           | 10          | 475,634                       | 1,296,970     |
| The same answer and the next, 1,500 each    | 6           | 6           | 529,467                       | 1,370,895     |
| The same answer and the next, 7,000 each    | 0           | 1           | 738,234                       | 1,496,031     |
| **What each answer really leaves of 9,000** | **0**       | **3**       | **711,817**                   | **1,461,701** |

At 0.367 tokens a character, the chosen way adds about 261,000 tokens a day in lervo and 536,000 in axli, over 177 and 374 contexts: about 1,500 tokens a context, next to about 55,000 in a context's first request. Part of it arrived later anyway. For the 1,500-character way that part was 249,011 and 323,925 characters; for the chosen way it was not counted. The three pairs left are in one commit.

Hooks that run at once each read the same list, so each carries the same rules. Counting answers within a second as such, the review found 3.6% more added characters in lervo and 2.3% in axli. An answer filled with rules leaves less room for news of work and for proposals, which then come with a later call; how often was not counted.

The replay has limits. Its last row takes 600 characters for the titles that end an answer and the recorded length of the answer's own rules, and not the documents it names. It sees only calls that Lervo answered, so a call that got no answer, which now also brings rules, is not in it. The cost of reading the added text again in later requests is not in the table.

**The hook.** One process ran the hook with the step and without it in turn, 38 times each, for three calls after an emptied context, at a load of about 40 on 10 cores:

| Call                                         | Without, p50 and p95 | With, p50 and p95 |
| -------------------------------------------- | -------------------- | ----------------- |
| A read that leaves rules out                 | 169 and 411 ms       | 167 and 382 ms    |
| The next call, which brings 5,525 characters | 71 and 213 ms        | 119 and 299 ms    |
| A later call, with nothing left to bring     | 125 and 284 ms       | 89 and 235 ms     |

So an answer that brings rules to a call with none of its own takes about 48 ms more, because it writes one record. The last row does not differ in what it does, so differences of 36 ms here are noise. In the replayed day 195 answers in lervo and 484 in axli would have brought such rules, and the tool hook ran 65,557 times over all repositories on 2026-12-31.

## Verification

- `packages/repository-knowledge/test/knowledge-left-out-rules.test.ts`: the order, the room to the character, and which rules wait no longer.
- `apps/cli/test/terminal-left-out-rules.test.ts`: twelve rules of 1,000 characters for one folder all arrive with a read and one unrelated command, each once; an emptied context and a subagent get none; a held commit's reason brings them and its repeat none; a rule too long for a read comes although the read's call was held; and a push that is told 3,129 characters of its decisions, the longest seen, stays within 10,000 and leaves the rules to the next call.
- `apps/cli/test/terminal-knowledge-session-write.test.ts`: a state whose lists are all full reads back whole.
- Not measured yet: an installed day. `pli_137b259b` counts it the same way: pairs without the full text, 0 expected, with the denominators and the unknown, and the hook's time beside it.

## Alternatives

- **Give a read the whole answer and remember nothing.** It leaves 24 pairs in axli, because a search of a wide folder selects more than one answer holds.
- **Bring a rule only when its file has changed.** It needs a look at the files, and at most 54 of the 74 pairs could be covered: in 20, the read did not name a file of the commit.
- **Hold `lervo work wait --run` as a commit is held.** It covers only commits made that way, and a rule can arrive without a hold.
