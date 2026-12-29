# ADR-0702: Capture an owner record as one exchange, and keep feature choices out of rules

Status: `accepted`
Decision date: 2026-12-03
Amends: [ADR-0467](../0467-capture-owner-turns-semantically-in-the-knowledge-resident.md) (each owner turn assessed alone), [ADR-0687](../../store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md) (Rule lifecycle: a choice for one piece of work is none of the three sorts, and a captured decision is stored as a repository-wide rule, as ADR-0561 decides)
Amended by: [ADR-0727](../../maintenance/wakes/0727-wake-the-resident-only-for-changes-that-give-a-cycle-work.md) (a waiting record's quiet time is a due time, and its change wakes the resident only while messages wait), [ADR-0954](0954-give-background-capture-what-the-owner-said-before-the-exchange.md) (a message that started no record is assessed with what the owner said before it), [ADR-1013](1013-draw-one-line-between-a-standing-order-and-a-choice-for-one-piece-of-work.md) (what agents must do each time is a rule, also about one subject), [ADR-1068](1068-review-the-rules-in-force-and-end-what-is-over.md) (the catalog carries whole texts up to 256 KiB, and no text is cut)
Related: [ADR-0700](../../../coordination/work-records/0700-call-agents-only-when-work-changes.md) (rule 1: the owner's message starts or joins a record), [instruction capture runtime](../../../../specifications/knowledge/instruction-capture/runtime.md)

## Context

On 2026-12-03 the owner chose a color for unsent mentions in one short exchange with Yuna, Lervo's product owner agent:

| Time (UTC) | What the owner asked for                             | What capture made                  |
| ---------- | ---------------------------------------------------- | ---------------------------------- |
| 04:29:52   | The warning color, because mentions are already blue | `rule_8e563629`, a repository rule |
| 04:30:32   | A proposal for another color from the design system  | nothing                            |
| 04:32:37   | Amber                                                | `rule_1a8964b6`, a repository rule |
| 04:32:57   | Not amber after all, but the color first proposed    | still queued, never assessed       |

All four messages joined the same open work record (`pli_c9fdfb64`, ADR-0700 rule 1). Two things went wrong.

1. **Each message was assessed alone.** Capture reads one owner message with the agent reply it answered. The correction 20 seconds after "make it amber" waited in the queue while the earlier words became a rule, about 2.5 hours later. The later-words check (ADR-0687) compares only rules already stored, so it could not see a correction that was still queued.
2. **A choice for one feature became a standing rule.** The color of one pill in one screen is a decision for that feature. It belongs in the feature's spec and code, which Eren's #1009 already holds. Stored as an owner rule, it is delivered to every agent in every session, and the owner had to write a further message to retire both rules.

The capture catalog has a related limit (`pli_5432d42b`). It holds at most 32 instruction sources and yields no candidate when it is incomplete. axli has 64 owner rules, so capture there already makes none, and lervo is about 7 entries from the same limit.

## Decision

1. **The owner's messages in one record are one exchange.** Capture keeps each owner message that started or joined a work record queued with its record. It assesses the record's queued messages together, in the order the owner sent them, each with the agent reply it answered:
   - when the record closes; or
   - when the owner has written nothing more in that record for 10 minutes, so a long-lived record is not held back.

   Later words in the exchange win: a sentence that takes back, limits, or reverses an earlier one decides, and the earlier one yields no rule or decision of its own. One assessment reads at most 16 messages and 24 KiB of the owner's text. No message is left out: when a record's waiting messages reach that bound, the oldest batch is assessed then, as if the owner had gone quiet, and the rest keep waiting. A record's next batch is assessed in a later cycle, so it sees the rules the earlier batch made among the pending and stored rules, and can replace them; its later words still win. A message that started no record, such as a request typed at the owner's own terminal, is assessed alone, as today.

2. **A choice for one piece of work is that work's decision, not a rule.** When the owner settles how one feature, screen, document, or piece of work looks or behaves, capture classifies it as `none`. It is no owner rule. It is not a held `decision` either, because ADR-0561 stores a captured decision as a repository-wide rule. The work record it came from, and that work's spec and code, carry it. What agents must do or avoid each time some work comes up is a rule, also when it is about one subject (ADR-1013). The independent check applies the same line: it disagrees with a proposed rule that only fixes one piece of work's choice, with reason `feature_decision_not_rule`.

3. **The catalog lists every rule, and quotes as many as fit.** The capture catalog names every instruction source and owner rule by path, title, and content hash, up to 256. It includes each one's text while the texts fit in 64 KiB: the repository's own instructions first, then the owner rules newest first, by the store version their text became current in. Past that, a source is named by its title line. An old rule loses its text before a new one, because a rule named only by its title is the one a new statement is likeliest to repeat. A catalog that names every source is complete even when some texts are left out. Capture can then name any rule as replaced. The independent check and the later-words check read each replaced or later rule's catalog excerpt, up to 2 KiB, even when the request names it by title.

## Consequences

- A correction said within minutes wins before anything is stored. The exchange above yields no warning or amber rule. Its last choice, the failed-status color, is carried by the mention-pill work, its spec, and #1009.
- Owner rules stay few and standing. Feature choices stop reaching every session and stop needing a retirement.
- Capture of a record's messages waits up to 10 minutes after the owner's last message in it, or until the record closes. Owner turns at a terminal are not delayed.
- One assessment call reads up to 16 messages, instead of one call each. The ADR-0675 share therefore covers more of the owner's words.
- Bounded capacity moves from 32 entries to 256 names and 64 KiB of text, so axli's 64 rules and lervo's growth fit.

## Verification

- A replay of the four messages above, as one record with the agent replies between them, makes one assessment call with all four in order. With an assessment that classifies the exchange as `none`, it stores no owner rule and holds no decision.
- A message that started no record is still assessed alone, and right away.
- A record whose owner wrote again within 10 minutes is not assessed until 10 minutes after the last message, or until it closes.
- Twenty messages in one open record, written less than 10 minutes apart, are all assessed: the oldest 16 at once, and the other 4 once the owner goes quiet. None is removed unread.
- The independent check's instruction names `feature_decision_not_rule`, and the capture instruction classifies a single feature's choice as `none`.
- A catalog with 64 rules is complete, names all 64, and includes texts only up to 64 KiB.

## Rollout

1. This ADR, reviewed by Bora and accepted by the product owner.
2. Grouping by record, and the classification line in the capture and check instructions.
3. The catalog index and text budget.
