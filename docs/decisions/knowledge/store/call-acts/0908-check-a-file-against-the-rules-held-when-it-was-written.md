# ADR-0908: Check a file against the rules held when it was written

Status: `accepted`
Decision date: 2026-12-23
Amends: [ADR-0886](0886-bring-the-rules-for-editing-at-proven-writes-and-before-the-commit.md) (which rules a found file is checked against, and when the rules come back after a context is emptied), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md#rules-a-turns-writes-were-checked-against)
Amended by: [ADR-0970](0970-print-the-rules-for-written-files-at-the-start-that-emptied-them.md) (an emptied context gets the turn's rules at its start; the first tool call brings what is left)
Amended by: [ADR-1054](1054-give-an-emptied-context-the-rules-for-the-files-the-session-last-wrote.md) (the rules are due for the files of the session's last turn that wrote, and outlive a prompt)
Amended by: [ADR-1067](1067-hold-a-program-lervo-does-not-read-until-the-rules-for-written-files-are-whole.md) (until ADR-1136)
Related: [ADR-0852](../0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md), [ADR-0853](../0853-record-what-each-rule-delivery-carried-and-for-which-call.md), [ADR-0856](0856-bring-an-action-rule-only-at-the-acts-it-governs-and-at-the-hand-over-that-decides-them.md)

## Context

A file a shell command wrote is found by a later look at the checkout (ADR-0886). The provider may compact the session's context between the write and the look. The session's delivered set is then empty, so the look checked the file against nothing and recorded its rules as `not_received`, although the session held them when it wrote.

The installed records of the `lervo` project show it. From 2026-12-22T00:00Z to 2026-12-23T07:06Z, 23 turns ended with a rule recorded as missing. In all 8 of them since 05:50Z, the rule had come whole earlier in the same turn. One was traced through its transcript: the file was written at 06:27:02Z, the context was emptied at 06:29:01Z, and the rules came at 06:29:15Z. About four more have the same order. About three are likely real: a shell write ran after the context was emptied and before the rules came back.

The daily report could not show either case. The resident read rule deliveries from the project's own event store, and the hooks record them in the knowledge store. Every report therefore said that no delivery was found.

## Decision

### A found file is checked against the rules held when it was written

When a context empties while a write is unproven, the session's state keeps the rules it held and the time. A look gives each file its time: the later of its write time and change time. A committed file takes the earlier of that and its commit's time, and a deleted one takes its commit's. The file is checked against the rules of the first context that ended at or after that time, else against the rules held now. A file committed and then changed again is checked for both writes.

At most two emptied contexts are kept, about 7 KB each of the state's 64 KB. They go when the unproven writes are accounted for.

### An emptied context gets the turn's rules back at its first tool call

When a context empties in a turn that wrote, or may have written, the next tool call looks at once instead of after 10 seconds. It brings the rules for every file the turn wrote as context, never as a denial. An agent in the middle of a change thus has the rules for editing again before its next shell write, unless that first call is itself the write.

A look that fails finds no file. That call still brings the rules for editing any file, and says that Lervo could not see which files were written, or, beside the files it already knows of, whether others were. Rules that do not fit come with the next call. The rules stay due, so the next look, 10 seconds later or at a commit, brings those for the files it finds. It does not look at every call in between: a Git that does not answer would hold each one for up to a second. A look that failed before the emptying delays nothing.

A turn that wrote nothing gets nothing extra, so a read-only turn is not flooded.

### The daily report reads the store the hooks write

The resident's report opens the knowledge store for reading. A store it cannot read is reported as unreadable, never as a day without deliveries.

## Criteria and denominators

Measured from the installed build over one full UTC day after install, from the records of ADR-0853 and the turn judgments of ADR-0738. A figure the window cannot give is unknown.

| Measure                            | Numerator                                                         | Denominator                                | Baseline                                       | Target |
| ---------------------------------- | ----------------------------------------------------------------- | ------------------------------------------ | ---------------------------------------------- | ------ |
| Breaks whose rule came too late    | confirmed breaks of an owner rule the session did not hold before | confirmed breaks of owner rules            | 0 of 35 with a scope; 6 of the 35 are unknown  | 0      |
| Turns with a rule recorded missing | writing turns with a missing rule                                 | writing turns, unproven ones counted apart | 11 of 223 (12-22), 12 of 87 (12-23, to 06:53Z) | falls  |
| Rules brought outside their scope  | rules for an action brought at a call whose only kind is `read`   | rules brought at those calls               | 0 of 3,212 (12-23, part)                       | 0      |

The first row covers 2026-12-22T00:00Z to 2026-12-23T07:06Z. In that window 52 breaks were confirmed: 35 of owner rules and 17 of Lervo's own requirement to record promises. All 35 were of rules without a scope. The session had received 29 of them whole in the running context. For the other 6 the last whole delivery was before the context was last emptied, shortly before the turn's end, and the records do not say which came first, the break or the emptying.

The third row covers 2026-12-23T00:01Z to 07:06Z, 990 deliveries at read-only calls. Before ADR-0856, 6,790 of the 13,409 rules brought whole at such calls were rules for an action.

So late rules do not explain the breaks confirmed in this window: most were broken while held. Such breaks are found by the turn judgment of [ADR-0738](../turn-judgment/0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md), which sends them back; this decision does not change it.

### The installed day of 2026-12-24

The whole UTC day in the `lervo` project, builds 0.105.11 to 0.105.17, measured by `pli_9bdb9380` and `pli_559d6eea`:

| Measure                            | 2026-12-24                                                | Target | Result  |
| ---------------------------------- | --------------------------------------------------------- | ------ | ------- |
| Breaks whose rule came too late    | 0 of the 98 confirmed; 8 more found by grading the writes | 0      | not met |
| Turns with a rule recorded missing | 90 of 308                                                 | falls  | rose    |
| Rules brought outside their scope  | 0 of 3,070, at 4,588 read-only deliveries                 | 0      | met     |

- **Late breaks.** Each break of an owner rule the turn judgment confirmed was checked against the rules its context held when the turn began, counted from the start of that context. The day's 22 confirmed breaks of a promise are not among the 98: they break no owner rule. All 98 had their rule: also the 21 whose transcript could not be read, because the turn's start is recorded apart from it. The first count here gave 2 late breaks of 77 and 21 unknown. It was wrong: a resumed session records only the rules that changed, so two rules the context already held in full looked absent. The same count gives 85 of 86 for 2026-12-23 and 15 of 15 for 2026-12-25 to 06:40Z.
- **Writes before their rules.** The turn judgment does not find every break, so the turns that wrote before a rule arrived were graded apart, twice and blind to each other. Of the 90 turns with a rule missing, 13 have no transcript and are unknown, and 5 had written nothing before the rule came. The other 72 give 1,000 pairs of a turn and a rule: 8 broken, 955 not, 37 unknown. The 8 are in 5 turns, and each was written before its rule came: three put tests inside a source file (`rule_8bc93ef9`), two swallow a failure (`rule_9936d272`), two write a value into the logic (`rule_26281f8c`), and one is a style (`rule_8d673d34`). A pair counts as broken only when both readings say so. Both readings came from the same model and no person confirmed them, so 8 is what both call broken, not a proven count.
- **The grading before it.** The first grading showed each write only up to 2,500 characters, which left 36% of the text unseen, and gave 4 broken, 942 not, 54 unknown. The 56 turns with a cut write were graded again with every character. That added 5 breaks, and 1 of the 4 became unknown because neither reading was sure of it in full.
- **Why the missing turns rose.** The rise starts with the first release that lets a possible write run before its rules (ADR-0886, in v0.105.6, committed 2026-12-23T03:55Z). Of the turns with a rule checked at a write, 14 of 781 had one missing from 2026-12-22T00:00Z to 2026-12-23T04:00Z, and 180 of 563 from then to 2026-12-25T00:25Z. In 73 of the day's 90 turns every missing rule came whole after the turn's last emptying. The records do not say whether the write ran in that last context: 69 of the 73 turns were emptied during the turn, and in 49 of those a missing rule had also come whole in an earlier context. In 5 of the 73, nothing had run in the last context before the rule came, so the write was earlier. One case was read in full: an emptied context's first shell write ran at 00:04:15Z on 2026-12-25, and the look at the next call brought the rules at 00:04:46Z.
- **What it means.** The order ADR-0886 accepted, a possible write before its rules, fits when the rise began and the one case read in full. How many of the 90 turns it explains is unknown, and a rule counted missing although an earlier context held it is not excluded. So 29% of writing turns is the most of these recorded turns this order can account for, not its measured share. The grading above gives the harm both readings agree on: 5 of the 72 turns read broke a rule that had not arrived, with 37 pairs and 13 turns unknown. The order [stays](#a-rule-before-its-decision).
- **Outside the scope.** The 3,070 rules are 28 different ones. None names an action in its scope as the store held it on 2026-12-25; the scope at each delivery was not read back.

### A rule before its decision

**The order stays.** A possible write still runs before the rules for editing arrive ([ADR-0886](0886-bring-the-rules-for-editing-at-proven-writes-and-before-the-commit.md)). On 2026-12-24, 72 turns wrote before a rule and could be read, and both readings call 5 of them broken. The earlier order ([ADR-0860](0860-hold-a-shell-statement-lervo-does-not-model-as-a-possible-write-for-the-rules-for-editing.md)) held a call only for a rule whose scope names `edit`. Of the other 67 turns, 12 had only rules bound to paths late, so it could have held a call in at most 55 of them for a late rule. That cost is what ADR-0886 removed. How often it would have held one was not measured.

- **Not measured.** The order was not changed and tried, so whether the 8 breaks would have been avoided is unknown. The earlier order could have brought the rule first for at most 7 of them, in 4 turns: the eighth broke `rule_8d673d34`, which is bound to paths.
- **What became of the 8.** Every rule arrived before the commit, from 6 seconds to 20 minutes before it. One break was corrected, 16 seconds after its rule came: a path written into the logic became a named constant. The other 7 were committed as written. On 2026-12-25, 5 of them are on `main` and 2 are in an open pull request. So a rule that arrives after the write and before the commit did not get the write corrected in 7 of 8 cases, and the order was looked at again for that reason. It stays: whether the reverse order would lower the breaks is not known. What is to be fixed is that nothing judged the written text ([ADR-0968](../turn-judgment/0968-judge-what-a-commit-wrote-and-send-its-breaks-back.md)).
- **Unknown.** 37 of the 1,000 pairs of a turn and a rule could not be settled, and 13 turns have no transcript. For 21 of the day's 98 confirmed breaks the moment of the break cannot be read, though their rule was held when the turn began.
- **Not met.** The target of 0 stays, and the 8 breaks count against it.
- **With the rule held.** The day's 98 confirmed breaks were made by turns that held the rule. That is a rule received and not followed, and `pli_4df4e079` has it. That these writes copied a shape the repository already has is a guess.

**Outside the scope.** The baseline is 6,790 of 13,409 rules brought whole ([ADR-0856](0856-bring-an-action-rule-only-at-the-acts-it-governs-and-at-the-hand-over-that-decides-them.md)). Since the call's kind is recorded, a rule is outside when its scope names actions and none is a kind of that call:

| UTC day                  | Rules brought whole | Outside | Kind unknown | Rules for editing at only a possible write |
| ------------------------ | ------------------- | ------- | ------------ | ------------------------------------------ |
| 2026-12-22               | 9,256               | unknown | 9,256        | unknown                                    |
| 2026-12-23               | 10,293              | 0       | 195          | 1,065                                      |
| 2026-12-24               | 16,084              | 0       | 181          | 68                                         |
| 2026-12-25, until 09:15Z | 7,615               | 0       | 40           | 34                                         |

Lervo gives the kind itself, so 0 shows that the selection agrees with the classification, not that the classification is right. The baseline was counted by the call's decision and these days by its kind. Rules named only by ID are not counted, the scopes are those held on 2026-12-25, and 496 of the rules of 2026-12-24 had their scope decided again after the delivery. The measuring goes on in `pli_559d6eea`.

## Rejected alternatives

- **Keep the delivered set through a compaction.** The model no longer holds the text, so later calls would go without rules they need.
- **Count a file written before the emptying as held without a record.** That would pass a check Lervo did not make.
- **Deny the first call after an emptying.** It is usually a read, and holding reads was the cost ADR-0886 removed.
- **Bring every rule for editing after each compaction.** A turn that only reads would be flooded again.

## Consequences

- When the first call after an emptying is itself a shell write, its rules arrive with it, not before it.
- A turn that wrote nothing before the emptying still follows ADR-0886: its first shell write can run before the rules arrive.
- Within one context, a rule counted `held` may still have arrived after the write.
- Beyond two emptied contexts the oldest is dropped, and its files are checked against the next one's rules.
- A committed file whose bytes were touched later by another tool, such as a checkout, takes its commit's time.
- Whether these changes lower the installed counts is unknown until a release carries them.

## Verification

- `apps/cli/test/terminal-held-rules.test.ts`: the bound, the boundaries, and that only rules are kept.
- `apps/cli/test/checkout-changed-files.test.ts`: a committed file is timed by its write, a deleted one by its commit, and one changed again by both.
- `apps/cli/test/terminal-shell-writes.test.ts`: the first call after an emptying looks at once, the rules stay due until all are given and after a look that failed, a failed look is told beside a known file, and only a turn that wrote or may have makes them due.
- `apps/cli/test/terminal-turn-rules-stop.test.ts`: a file written before the emptying is checked against the rules held then, and one written after against the rules held now, whether the `Stop` or the first call finds it.
- `apps/cli/test/terminal-knowledge-delivery.test.ts`: after a compaction, `git status` brings the rules of what the turn wrote as context, and a turn that wrote nothing gets none.
- `packages/repository-knowledge-runtime/test/owner-turn-capture-work-deliveries.test.ts`: the report shows a delivery the knowledge store recorded.
