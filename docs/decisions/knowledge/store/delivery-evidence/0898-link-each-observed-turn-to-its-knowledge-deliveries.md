# ADR-0898: Link each observed turn to its knowledge deliveries

Status: `proposed`
Decision date: 2026-12-23
Amends: [ADR-0197](../../../execution/providers/0197-unmanaged-terminal-context-observation.md) (what the coverage report shows of a turn)
Related: [ADR-0852](../0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md) section 5 (`loaded` per turn), [ADR-0853](../0853-record-what-each-rule-delivery-carried-and-for-which-call.md) (rule forms), [ADR-0541](../../../execution/grounding/0541-bind-agent-queries-to-the-turn-and-observe-path-references.md) (selected and referenced per turn), [turn knowledge use](../../../../specifications/execution/events-and-privacy/terminal-observations/turn-knowledge-use.md), pli_4d8b9504ef53147ddb39d9f6

## Context

A closing turn's record says which sources the turn selected, referenced, and read. It says nothing of the owner rules the turn was shown or applied. The knowledge store records both: `knowledge.delivery.observed` names the delivered rules found in the provider's transcript, and `knowledge.delivery.acknowledged` names the rules the agent said it applied.

No reader could join the two. The turn's `providerSessionDigest` and the delivery's `sessionDigest` hash the same session in different ways, and a delivery's `turnDigest` names one hook answer, not a turn. On this Mac, from 2026-12-21T12:00Z to the measurement on 2026-12-22, the event store held 401 observed turns and the knowledge store 4,033 deliveries, 2,190 observations, and 363 acknowledgements. They named 11 and 12 sessions, with no digest in common.

## Decision

**The turn's record carries the link, and the reader joins.** From event schema 32, `terminal.turn.observed` has an optional `knowledgeLink`:

- `sessionDigest`: the digest the knowledge store keeps for the session.
- `startSeq`: the knowledge store's newest sequence at the turn's own prompt, or null when that prompt recorded none.

**Every ending writes the link.** The prompt keeps both values in the turn's open marker, so a turn that the next prompt, a session start, a cached-base prompt, or the six-hour expiry ends carries the same link as one its `Stop` ends. On 2026-12-22 UTC, 360 of the 607 turns recorded in the `lervo` repository ended without a `Stop`. A link only at the `Stop` would leave the rules of most turns unknown.

The record cannot hold the rules themselves. The observer reads the transcript after the `Stop` has answered, so at the `Stop` the turn's last deliveries are not observed yet.

**A turn's rule records** are those of its session after `startSeq`, from its prompt up to the session's next prompt. The next prompt is the bound, not the `Stop`, because a turn that a `Stop` held goes on, and its second `Stop` records no turn. Two kinds of delivery in that span are not the turn's:

- A `launch` delivery. It put rules in the system prompt before any prompt, and no observer looks for them.
- A `session_start` delivery after the turn's first `Stop` with nothing else of the session recorded after it in the span: a compaction or clear between turns. One followed by a call's delivery or an acknowledgement came inside a held turn and stays. In a turn with no `Stop`, every `session_start` delivery is read this way, because any of them may be the one that ended the turn.

A cached-base prompt prepares no context, so the turn it ended stops at the time that turn's record gives.

**`lervo terminal coverage` shows each turn's `knowledgeUse`**, and every state names its evidence or its reason:

- A rule is `injected` only when the observer found it in the provider's transcript. A delivered rule that was not found is listed as unobserved.
- A rule is `used` only as far as the agent said so. The state is `stated`, never proven.
- Injected and used documents are always `unknown`. Direct provider work returns no receipt for a document and no sign of its use. `loaded` and `referenced` keep their own meaning and are not promoted.
- What was not observed is `unknown` with a reason code, never zero.

The prompt hook reads rules and memory from the knowledge store side by side. `startSeq` is the lower of the sequences the two saw, so a delivery recorded between them stays in the turn.

## Rejected alternatives

- **Write the injected rules into the turn's record.** The record is written before the observer runs, so it would hold a partial list that reads as whole.
- **Make the observer write a second turn event.** The same fact would then have two owners, and a late observation would need a correction event.
- **Use one session digest in both stores.** Records already written keep the old one, and the turn's digest is separated by domain on purpose.
- **Join by time alone.** Two sessions run side by side on one Mac, so a time span holds both sessions' deliveries.
- **Count a delivered rule as injected.** The hook's answer proves what Lervo sent, not what the model received.
- **End the turn at its `Stop`.** Rules delivered and acknowledged after a held `Stop` would belong to no turn.

## Consequences

- Turns recorded below schema 32 have no link and show `no_knowledge_link`. So do turns that ended without a `Stop` when their marker or settlement request was written before it kept the link.
- A session with no agent, such as the owner's own terminal, can reach a prompt where neither read opened the store. Its turn shows `turn_start_unknown`.
- Rules delivered at session start, before the turn's prompt, and rules a launch carried are not counted in it. A compaction inside a turn that was held or had no `Stop`, and that then recorded no delivery and no acknowledgement, reads as one between turns, so its rules are left out. Rules sent by title or ID alone are not counted as delivered in full.
- When the next prompt's hook records nothing, that prompt's records count in the turn before it.
- The report reads the knowledge store once, from the earliest shown turn to the store's end. Its cost grows with what was recorded since that turn, not with the store's whole history, and `--limit` bounds the turns.
- Measured on this Mac on 2026-12-23 at load 24 to 26, over the newest day of the store (14,865 of 114,404 sequences) with 20 turns, that read took 1.2 to 3.6 s in five runs. The whole command took 38 and 46 s against 34 s for one run of the installed 0.105.4, because it already checks and reads the whole event history. This record does not change that.
- The observer leaves some deliveries without an observation. Over the same day, 1,091 of the 3,684 deliveries that carried a rule in full had none, some of them older than deliveries of the same session that were observed. Their rules are listed as unobserved unless another delivery of the turn shows them, so the injected rules are a lower bound. [ADR-0900](0900-settle-every-delivery-that-waits-to-be-observed.md) names the causes and settles them.
- A knowledge store that does not open leaves the rest of the report, and its turns show `knowledge_store_unreadable`. The command writes the failure's own code and message to standard error. A read that fails after the store opened fails the command.
- The link adds a digest and a number to the event: no rule text, prompt, or path.

## Verification

- **Tests.** `terminal-turn-knowledge-link.test.ts` covers the schema 32 boundary. `turn-rule-use.test.ts` covers the window, the session, launch rules, each place a session start can fall, and settled observations. `terminal-turn-knowledge-use.test.ts` in diagnostics covers each state and reason, and in the event contract that redaction keeps the link. `terminal-turn-rule-use.test.ts` runs the hooks end to end, with a held turn, both orders of the prompt's two reads, a store that does not open, a turn ended by the next prompt or by a session start, and a settlement request without a link. `terminal-turn-settlement.test.ts` covers the link of a turn ended by a cached-base prompt or by expiry, at writers 17 and 32. Each of 9 mutations of the launch, session start, and store failure handling fails at least one test. So did 14 mutations of the join, run before that handling was added. So did each of 11 mutations of the link of a turn without a `Stop`.
- **Installed day.** On the first full UTC day after a release that carries this record, count the observed turns by injected and used state and by reason, with the denominator. Report what was not measured as unknown.
