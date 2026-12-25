# Turn knowledge use

From schema 32, a closing turn's record leads to the owner rules its session received and named, so `lervo terminal coverage` can show `injected` and `used` beside `selected`, `referenced`, and `loaded` ([ADR-0898](../../../../decisions/knowledge/store/delivery-evidence/0898-link-each-observed-turn-to-its-knowledge-deliveries.md)).

## The link in the turn's record

`terminal.turn.observed` gains an optional `knowledgeLink` object. Both fields are required:

- `sessionDigest`: the SHA-256 of the provider session ID, as the knowledge store's delivery events keep it. It differs from the record's `providerSessionDigest`.
- `startSeq`: the knowledge store's newest sequence when the turn's own prompt read it, an integer of 0 or more. When the prompt read both rules and memory, it is the lower of the two. It is null when the closing turn's own prompt recorded none.

Every ending of a turn writes the link when the repository's writer selects schema 32 or later. Below that, the turn is written as before, and schemas 1 through 31 reject the field. The prompt keeps both values in the turn's open marker, and a settlement request copies them, so a turn that ended without its `Stop` has the same link. One whose marker or request predates that has none. The link holds no rule ID, prompt, text, or path. `apps/cli/src/terminal-turn-knowledge-link.ts` owns what the prompt keeps, how an ending reads it, and the schema boundary.

## Which records belong to a turn

A record of the knowledge store belongs to the turn when all of these hold:

- It names the link's `sessionDigest`, and its sequence is above `startSeq`.
- It occurred at or after the turn's `terminal.context.prepared`.
- It occurred before the same session's next `terminal.context.prepared`, when there is one. A turn held at its `Stop` goes on, and its later `Stop` records no turn, so the `Stop` is not the bound.

An observation belongs to the turn of the delivery it settles, whenever it was written.

Two kinds of delivery in that span are not the turn's:

- One whose trigger is `launch`. Its rules went into the system prompt before any prompt, and no observer looks for them.
- One whose trigger is `session_start`, at or after the turn's first `Stop`, when the session recorded no other delivery and no acknowledgement after it in the span. It is a compaction or clear between turns. One that such a record follows came inside a held turn and belongs to it. In a turn with no `Stop`, this holds for every `session_start` delivery.

A turn that a cached-base prompt ended (`repositoryUnobservedReason: cached_base_boundary`) stops at its record's own time, which is that prompt's. Otherwise, when the next prompt records no context, its records count in the turn before it.

## What the report shows

Each turn's `knowledgeUse` has `rules` and `documents`, each with `injected` and `used`.

| State                      | Meaning                                                                         | Evidence                    |
| -------------------------- | ------------------------------------------------------------------------------- | --------------------------- |
| `rules.injected: observed` | At least one rule delivered in full was found in the provider's transcript.     | `provider_transcript_match` |
| `rules.used: stated`       | The agent said it applied at least one rule. It is the agent's word, not proof. | `agent_acknowledgement`     |
| `unknown`                  | Not known, with a reason below.                                                 | none                        |

`unobservedRuleIds` lists the rules delivered in full and not found in the transcript. The rules for every reply that end a prompt's answer in full count here, and are observed like the others ([ADR-0931](../../../../decisions/knowledge/store/delivery-evidence/0931-observe-the-rules-that-end-every-answer.md)). A rule sent by its title or ID alone is not counted as delivered in full.

| Reason                       | When                                                                                                                            |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `turn_not_observed`          | No end of the turn was recorded.                                                                                                |
| `no_knowledge_link`          | The turn's record has no link: it is below schema 32, or it ended without a `Stop` and its marker or request predates the link. |
| `turn_start_unknown`         | The link's `startSeq` is null.                                                                                                  |
| `knowledge_store_unreadable` | The knowledge store did not open. The rest of the report is still shown.                                                        |
| `no_rule_delivery`           | No delivery of the turn carried a rule in full.                                                                                 |
| `not_observed_yet`           | A delivery carried rules, and no observation has settled it.                                                                    |
| `delivery_not_observable`    | A delivery carried rules, and Lervo cannot read its provider's transcript, so nothing will settle it.                           |
| `transcript_unmatched`       | Every delivery was settled, and none of its rules was found, or a day passed with nothing written after it.                     |
| `no_acknowledgement`         | The agent named no rule it applied.                                                                                             |

Documents are always `unknown`: `injected` with `unmanaged_no_adapter_receipt`, and `used` with `internal_use_unsupported`. A document the turn read stays in `loaded`, and one it named stays in `referenced`.

An unknown is never shown as 0. The report reads the knowledge store once, from the earliest shown turn's `startSeq` to the end. When the store does not open, the command also writes that failure's code and message to standard error. A read that fails after the store opened fails the command.
