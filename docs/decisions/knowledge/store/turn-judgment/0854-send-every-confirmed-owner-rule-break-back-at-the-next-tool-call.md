# ADR-0854: Send every confirmed owner rule break back at the next tool call

Status: `accepted`
Decision date: 2026-12-19
Amends: [ADR-0744](../0744-escalate-repeated-owner-rule-violations-and-check-lines-at-the-next-tool-call.md) (A line check at the next tool call), [ADR-0753](0753-hold-a-violation-found-after-its-turn-at-the-sessions-next-stop.md) (what the next `Stop` holds for an earlier turn), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md)
Amended by: [ADR-0877](0877-judge-the-work-records-a-turn-wrote-as-words-of-the-turn.md), [ADR-0945](0945-count-what-both-paths-sent-back-and-what-followed.md), [ADR-0955](0955-ask-again-whether-a-rule-is-in-force-before-acting-on-its-break.md) (a break of an ended rule denies nothing), [ADR-0968](0968-judge-what-a-commit-wrote-and-send-its-breaks-back.md), [ADR-1118](../../../coordination/work-records/promises/1118-ask-a-promise-again-when-its-agent-has-opened-a-record-since.md) (a promise is asked again before a call is denied for it), [ADR-1128](../delivery-evidence/1128-say-and-record-what-a-hook-could-not-finish-telling.md) (a step that could not finish says so), [ADR-1168](../../../execution/providers/resource-limits/1168-start-a-session-past-the-transcript-bound-with-its-earlier-sessions-context.md) (a different transcript is read from its own first line), [ADR-1217](../../../operations/storage/file-events/1217-keep-a-sessions-delivery-state-and-send-backs-in-one-database-each.md) (the records are rows of one database, and no lock file is taken)
Related: [ADR-0852](../0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md) (builds section 4), [ADR-0770](0770-hold-a-turn-only-for-missing-actions-and-count-language-breaks.md), [ADR-0738](0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md), [ADR-0853](../0853-record-what-each-rule-delivery-carried-and-for-which-call.md), pli_4df4e079d1427540d07776ac, pli_72cea7a9c6376cdd3d6cd17c

## Context

Owner rules reach the agent whole and are broken anyway. ADR-0853 counted 51 confirmed breaks in 49 of 965 judged turns from 2026-12-18 to 2026-12-19 11:15Z. Read from a copy of the turn judgment record of that period:

| Rule                                   | Breaks after which a `Stop` held the turn | Put right when judged again |
| -------------------------------------- | ----------------------------------------- | --------------------------- |
| `rule_6521fb1a` (owner verifies fixes) | 19                                        | 19                          |
| `rule_6fe42568` (never fail silently)  | 3                                         | 3                           |
| `rule_c460e176`, `rule_4506ba89`       | 2 each                                    | 2 each                      |
| `rule_f6e52295`, promise records       | 1 and 2                                   | 1 and 2                     |

The breaks no one sent back were those no `Stop` held:

- **A break of a rule that is counted, never held.** ADR-0770 counts a break of the conversation language rule (`rule_c57d6e8be3fe72776cb83c26`), because a `Stop` comes after the words are shown. Each of the 29 located language breaks was a short progress line between tool calls, such as "Now the PR."; none was a last message.
- **A break the resident confirmed later.** A `Stop` that ran out of time leaves its turn to the resident context server (ADR-0753). What the resident confirms is held only at the session's next `Stop`, a turn later, and not at all when the session ends first.
- **A break mid-turn.** A `Stop` sees the whole turn at its end, so a break written early is never told while the turn could still keep the rule.

ADR-0744 planned a line check at the next tool call, and ADR-0852 section 4 widened it to every agent. Neither had code. A first version of this decision checked only the language rule, by the script of the words. It was withdrawn before release: it answered one rule by its own path, and every other rule waited for a `Stop`.

The cause: a confirmed break goes back to the agent only through a `Stop`'s hold, which counted rules never get, a late judgment gets a turn late, and a break early in a turn gets only at the turn's end.

## Decision

### One send-back record per session

Every judgment of a session's words writes what it confirmed broken into one record for that provider session: the line check below, the `Stop`, the `Stop` after a hold, and the resident's judgment of a turn or of its correction, including a check that ran out of time and was finished later. No rule and no language has a path of its own. A violation a hold names is not added, since the hold tells it, and a violation of a rule the record cannot quote is not added.

Each send-back keeps the rule's ID, its text (at most 600 characters), the quoted words (at most 300), where it came from (`line_check` or `turn_judgment`), its turn key and part (`turn` or `after_hold`) when a turn judgment found it, the transcript stretch the words were judged in, and the break's place: the byte offset where its message or action starts in that transcript. The provider adapter names the line each message or action starts on, and the reader knows where each line starts. A send-back tells of every break of its rule written before the agent heard it. So it covers a break of the same rule in the same transcript at its own place, or at a place before its delivery, whichever judgment found it first. A break written after the delivery is a new one, in the same turn as in a later one. A `Stop` judges the whole turn, so the stretch it read says nothing of which break is which. When either place is unknown, as for a last message the transcript did not hold yet, a send-back covers a break of the same rule from the same turn part. Words with neither are covered by nothing: a break may be told twice, never not at all. Until it is delivered, a send-back carries only its own break: a later break of its rule adds nothing to the record, since the delivery will tell of it, but the agent has not heard of that break yet.

The record is `.lervo/state/knowledge/send-backs/<session key>.json`, host-private. It keeps the newest 64 send-backs per session, and at most 256 sessions, the least recently changed removed first. Every change takes one lock (`send-backs.lock`); a change that changes nothing writes nothing. A record that does not read is never written over: the change fails, and the judgment says so.

### A tool call after a confirmed break is denied once

The knowledge handler's `PreToolUse` reads the session's record beside its other reads, within a 500 ms budget of its own. When a send-back is undelivered, it takes the oldest three, marks them delivered at the time and at the transcript size, and denies that one call. The reason names each rule, quotes its text and the words, and says:

- the words are already shown and stay as they are (ADR-0770);
- keep these rules from here on;
- the same call runs when the agent makes it next.

Nothing waits for approval. The next call finds those send-backs delivered and runs, unless more were recorded meanwhile. A denied call delivers no knowledge and records no gate check or write; those come with the same call when it is made next. A subagent's call is not denied for the session agent's words. Tools the knowledge handler does not answer deliver nothing; a break waits for the next call it does answer.

A delivery past the budget, or one marked just as the hook stopped waiting, is taken back, so the next call delivers it. A record that cannot be read delivers nothing and the call runs; the report counts that record as unreadable.

### What became of each send-back

A delivered send-back is `pending` until the first judged words after its delivery settle it: a judgment that finished its rule, read its transcript from at or before the delivery, and judged a message written after it. It is `broken_again` when that judgment confirmed a break of the rule placed at or after the delivery, or in a message the transcript did not hold yet, and `kept` otherwise. A break before the delivery, such as the one sent back, never settles it. A later judgment that starts past the first words after the delivery never read them, so it does not settle it. A judgment that knows no place of its words settles only when its whole stretch came after the delivery. Words that judged nothing, words of another transcript, a judgment that did not finish the rule, or a turn with no message after the delivery leave it `pending`, never `kept`.

### The line check

After a served `PreToolUse` has answered, the hook starts a check of the session's words written since the last check. It runs for the session agent of every provider whose reading separates turn messages; never for a subagent's call, and never for a call answered outside the context server. The hook does not wait for it: its judgment is parked as `line_check`, beside the other parked judgments. `apps/cli/src/rule-line-check.ts` holds the check.

- **Claim.** Under the record's lock (200 ms wait), a check claims the stretch from `checkedTo`, the transcript size through which words were read, to the current size. A claim younger than 120 s blocks another check; an older one is taken over, and the older check's finding is dropped. A different transcript, or one shorter than `checkedTo`, is read from its start.
- **Read.** It reads at most 512 KiB of whole lines and judges only the words after the stretch's last prompt; words before it in a longer stretch are counted as `unchecked` stretches and bytes, never passed. A stretch with no agent words or records makes no call; up to 128 KiB of one with no retold message either is left unrecorded, without a lock, and read again by the next call. Messages the transcript holds only in the provider's words are shown to no judge; a finished check counts them in the record as `retold`, whatever the judgment did, and they are no `unchecked` stretch, since no later judgment can read them either.
- **Judge.** Its subjects are the owner rules in force with a `turn_words` point (ADR-0743), each with its text, whatever other points the rule has and whether it applies to every action or to a narrower scope. A check runs only beside a tool call, which is what delivers a rule with a `tool_call` point, and its stretch does not show the turn's earlier calls, so it leaves no such rule to the `Stop`. The judge is told that the turn is still running, so a rule about how a turn ends is not judged broken by words that end before the turn does. The judgment has 60 s.
- **Record.** What it confirmed broken is added as `line_check` send-backs; its words settle pending send-backs as above. Rules that cannot be read, or a judgment that did not finish, count the stretch as `unchecked`.
- **Failure.** A read that fails releases the claim, so the next call claims the stretch again. A check that throws leaves its claim; a call after 120 s takes it over, and the `Stop` still judges the whole turn.

The agent's own instructions (ADR-0852, section 3) are subjects too, judged beside the rules in the same call. When they cannot be read, the stretch counts as `unchecked`, as it does for the rules.

### What a `Stop` holds

A `Stop` reads the record before it holds. A violation a send-back already carries is not held: its own break, or a break written before its delivery. A send-back not yet delivered reaches the agent only at the next tool call, which comes after the turn ends, so it never stands in for the hold of a later break of its rule. A violation the record covers is still not added to it, and a served `Stop` whose candidates are all carried answers before any provider call. What a `Stop` confirms and does not hold, such as a counted rule's break, goes into the record. The resident's judgment of a turn whose `Stop` left it unchecked sends back what it newly confirms, instead of waiting for the session's next `Stop`. The earlier-turn hold of ADR-0753 stays as the fallback: the next `Stop` holds a violation the resident confirmed only when no send-back covers it, because the record could not be written or the entry names no session.

### The report

`lervo knowledge rules violations --since <time>` adds, from the records changed since then: counts per state (`undelivered`, `pending`, `kept`, `broken_again`), each send-back with its source, rule, and quote, unreadable records as unknown, the `unchecked` stretches and bytes, and the `retold` messages. A record from before this count says so for good, also once it counts: the report names how many such records there are, since what came before is unknown. With `--agent` it says the records are per session and lists none. ADR-0945 adds them to the attention report and the daily report.

## Rejected alternatives

- **A check by the script of the words for the language rule.** It finds one kind of break of one rule, and every other rule would still wait for a `Stop`.
- **A detached model worker whose result denies a later call (PR #1568).** It kept a second process and a second result path beside the turn judgment. The parked judgment of the context server already owns time, cost, and failure for turn judgments.
- **Asking for the words again.** The words are shown; ADR-0770 forbids that ask.
- **Waiting for the agent to acknowledge the rule.** That is an approval gate; the denial asks for nothing before the call runs again.

## Consequences

- A confirmed break of any owner rule goes back to the session at its next answered tool call, with the rule's text and the words, whatever judgment found it.
- A break after the turn's last tool call goes back at the session's next turn's first call; the `Stop` holds it only when its rule is held.
- Each served tool call after new agent words may start one model judgment per session at a time. Its tokens and time per send-back are unknown until measured on the installed build.
- A break found by two judgments is sent back once, except one in a last message the transcript did not hold yet, which has no place while a line check knows no turn key.

## Verification

- `packages/repository-knowledge-runtime/test/owner-rule-send-back-record.test.ts`: a break of any rule is added; a held break and an unknown rule are not; one send-back across line check, `Stop`, resident, and a turn part with no place; one send-back for breaks before its delivery and a new one after; an undelivered send-back carries only its own break, a delivered one every earlier break of its rule in its transcript; settled by the first judged words after delivery, `kept` or `broken_again`, a message not yet in the transcript counted after, and every case left `pending`; three per denial; the bounds and the rule's cut; the claim, its takeover after 120 s, and the reset on a new or shorter transcript.
- `packages/repository-knowledge-runtime/test/owner-rule-send-back-store.test.ts`: no change, no write; an unreadable record is not written over and is counted; the session bound; claim and finish under the lock.
- `packages/repository-knowledge-runtime/test/owner-rule-turn-rejudge-cycle.test.ts`: the resident sends back what it confirms in a turn its `Stop` left unchecked, quoting the rule.
- `apps/cli/test/rule-line-check.test.ts`: words after the last prompt; skipped words counted; a break recorded with the rule and words; no words, no call and no write; unreadable rules or an unfinished judgment counted unchecked; a missing transcript claims nothing.
- `apps/cli/test/turn-judgment-send-back.test.ts`: a break repeated in the same turn after its send-back is held at the `Stop`, or sent back on its own by a served `Stop`, and settles the first send-back `broken_again`, which later clean words leave as it is; a break after the last tool call is held while an undelivered send-back of its rule waits, and a last message the transcript did not hold yet is held as a break after the delivery.
- `packages/adapter-contract/test/knowledge-turn-messages.contract.ts` and `owner-rule-turn-judgments.test.ts`: each entry names the line it starts on, and each line read is placed at its byte offset, a cut read too.
- `apps/cli/test/rule-send-back-delivery.test.ts`: denied once, then the call runs; the take-back; nothing to send writes nothing.
- `apps/cli/test/turn-judgment-served-answer.test.ts`, `turn-judgment-stop.test.ts`, `turn-judgment-promise.test.ts`: a served `Stop` sends back what it found and the next `Stop` holds nothing; the earlier-turn hold runs only when the send-back is not written.
- Outcome: on the installed build, `lervo knowledge rules violations --since <install time>` counts send-backs per state, and the share of turns whose breaks stayed uncorrected is compared with 51 breaks in 49 of 965 turns before.
