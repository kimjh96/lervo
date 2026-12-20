# ADR-0854: Send every confirmed owner rule break back at the next tool call

Status: `accepted`
Decision date: 2026-12-19
Amends: [ADR-0744](../0744-escalate-repeated-owner-rule-violations-and-check-lines-at-the-next-tool-call.md) (A line check at the next tool call), [ADR-0753](0753-hold-a-violation-found-after-its-turn-at-the-sessions-next-stop.md) (what the next `Stop` holds for an earlier turn), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md)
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

Each send-back keeps the rule's ID, its text (at most 600 characters), the quoted words (at most 300), where it came from (`line_check` or `turn_judgment`), its turn key and part (`turn` or `after_hold`) when a turn judgment found it, and the transcript stretch the words were judged in. One break is sent back once, whichever judgment found it first: a send-back covers a break of the same rule from the same turn part, or from words whose stretch overlaps it in the same transcript. So two quotes of one rule in one stretch give one send-back. A line check knows no turn key; when a later turn judgment of the same words records no stretch, it adds the break again. The resident reads the stretch the `Stop` recorded, so this happens only when the `Stop` recorded none.

The record is `.lervo/state/knowledge/send-backs/<session key>.json`, host-private. It keeps the newest 64 send-backs per session, and at most 256 sessions, the least recently changed removed first. Every change takes one lock (`send-backs.lock`); a change that changes nothing writes nothing. A record that does not read is never written over: the change fails, and the judgment says so.

### A tool call after a confirmed break is denied once

The knowledge handler's `PreToolUse` reads the session's record beside its other reads, within a 500 ms budget of its own. When a send-back is undelivered, it takes the oldest three, marks them delivered at the time and at the transcript size, and denies that one call. The reason names each rule, quotes its text and the words, and says:

- the words are already shown and stay as they are (ADR-0770);
- keep these rules from here on;
- the same call runs when the agent makes it next.

Nothing waits for approval. The next call finds those send-backs delivered and runs, unless more were recorded meanwhile. A denied call delivers no knowledge and records no gate check or write; those come with the same call when it is made next. A subagent's call is not denied for the session agent's words. Tools the knowledge handler does not answer deliver nothing; a break waits for the next call it does answer.

A delivery past the budget, or one marked just as the hook stopped waiting, is taken back, so the next call delivers it. A record that cannot be read delivers nothing and the call runs; the report counts that record as unreadable.

### What became of each send-back

A delivered send-back is `pending` until a judgment reads words of the same transcript written wholly after its delivery and finished its rule. Then it is `kept` when that judgment confirmed no break of the rule, or `broken_again` when it did. Words that judged nothing, words of another transcript, or a judgment that did not finish the rule leave it `pending`, never `kept`.

### The line check

After a served `PreToolUse` has answered, the hook starts a check of the session's words written since the last check. It runs for the session agent of every provider whose reading separates turn messages; never for a subagent's call, and never for a call answered outside the context server. The hook does not wait for it: its judgment is parked as `line_check`, beside the other parked judgments.

- **Claim.** Under the record's lock (200 ms wait), a check claims the stretch from `checkedTo`, the transcript size through which words were read, to the current size. A claim younger than 120 s blocks another check; an older one is taken over, and the older check's finding is dropped. A different transcript, or one shorter than `checkedTo`, is read from its start.
- **Read.** It reads at most 512 KiB of whole lines and judges only the words after the stretch's last prompt; words before it in a longer stretch are counted as `unchecked` stretches and bytes, never passed. A stretch with no agent words makes no call and moves `checkedTo`.
- **Judge.** Its subjects are the owner rules with a `turn_words` point (ADR-0743), each with its text. The judge is told that the turn is still running, so a rule about how a turn ends is not judged broken by words that end before the turn does. The judgment has 60 s.
- **Record.** What it confirmed broken is added as `line_check` send-backs; its words settle pending send-backs as above. Rules that cannot be read, or a judgment that did not finish, count the stretch as `unchecked`.
- **Failure.** A read that fails releases the claim, so the next call claims the stretch again. A check that throws leaves its claim; a call after 120 s takes the stretch over, and the turn's `Stop` still judges the whole turn.

Agent instructions, which ADR-0852 section 3 adds to the subjects, are not yet judged; the line check takes them when the turn judge does.

### What a `Stop` holds

A `Stop` reads the record before it holds. A violation the record already covers is not held, and a served `Stop` whose candidates are all covered answers before any provider call. What a `Stop` confirms and does not hold, such as a counted rule's break, goes into the record. The resident's judgment of a turn whose `Stop` left it unchecked sends back what it newly confirms, instead of waiting for the session's next `Stop`. The earlier-turn hold of ADR-0753 stays as the fallback: the next `Stop` holds a violation the resident confirmed only when no send-back covers it, because the record could not be written or the entry names no session.

### The report

`lervo knowledge rules violations --since <time>` adds, from the records changed since then: counts per state (`undelivered`, `pending`, `kept`, `broken_again`), each send-back with its source, rule, and quote, unreadable records as unknown, and the `unchecked` stretches and bytes. With `--agent` it says the records are per session and lists none.

## Rejected alternatives

- **A check by the script of the words for the language rule.** It finds one kind of break of one rule, and every other rule would still wait for a `Stop`.
- **A detached model worker whose result denies a later call (PR #1568).** It kept a second process and a second result path beside the turn judgment. The parked judgment of the context server already owns time, cost, and failure for turn judgments.
- **Asking for the words again.** The words are shown; ADR-0770 forbids that ask.
- **Waiting for the agent to acknowledge the rule.** That is an approval gate; the denial asks for nothing before the call runs again.

## Consequences

- A confirmed break of any owner rule goes back to the session at its next answered tool call, with the rule's text and the words, whatever judgment found it.
- A break after the turn's last tool call goes back at the session's next turn's first call; the `Stop` holds it only when its rule is held.
- Each served tool call after new agent words may start one model judgment per session at a time. Its tokens and time per send-back are unknown until measured on the installed build.
- A break found by two judgments is sent back once, except the turn-key gap above.

## Verification

- `packages/repository-knowledge-runtime/test/owner-rule-send-back-record.test.ts`: a break of any rule is added; a held break and an unknown rule are not; one send-back across line check, `Stop`, resident, and a turn part with no stretch; `kept`, `broken_again`, and every case left `pending`; three per denial; the bounds and the rule's cut; the claim, its takeover after 120 s, and the reset on a new or shorter transcript.
- `packages/repository-knowledge-runtime/test/owner-rule-send-back-store.test.ts`: no change, no write; an unreadable record is not written over and is counted; the session bound; claim and finish under the lock.
- `packages/repository-knowledge-runtime/test/owner-rule-turn-rejudge-cycle.test.ts`: the resident sends back what it confirms in a turn its `Stop` left unchecked, quoting the rule.
- `apps/cli/test/rule-line-check.test.ts`: words after the last prompt; skipped words counted; a break recorded with the rule and words; no words, no call; unreadable rules or an unfinished judgment counted unchecked; a missing transcript claims nothing.
- `apps/cli/test/rule-send-back-delivery.test.ts`: denied once, then the call runs; the take-back; nothing to send writes nothing.
- `apps/cli/test/turn-judgment-served-answer.test.ts`, `turn-judgment-stop.test.ts`, `turn-judgment-promise.test.ts`: a served `Stop` sends back what it found and the next `Stop` holds nothing; the earlier-turn hold runs only when the send-back is not written.
- Outcome: on the installed build, `lervo knowledge rules violations --since <install time>` counts send-backs per state, and the share of turns whose breaks stayed uncorrected is compared with 51 breaks in 49 of 965 turns before.
