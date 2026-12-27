# ADR-1021: Say which context of a session a delivery went to

Status: `accepted`
Decision date: 2026-12-27
Amends: [ADR-0853](../0853-record-what-each-rule-delivery-carried-and-for-which-call.md) (a delivery record names whose context it went to), [ADR-0941](0941-keep-what-each-subagent-received-apart-from-its-session.md) (a subagent's record names its own `contextStartedAt`)
Related: [ADR-0759](../../../distribution/0759-converge-the-event-writer-target-on-the-newest-schema-its-release-reads.md), [ADR-0949](0949-stop-counting-an-earlier-launchs-rules-once-another-launch-runs.md), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md), [`knowledge.delivery.recorded`](../../../../specifications/knowledge/knowledge-store/events.md)

## Context

A subagent works in a context of its own. ADR-0941 keeps what each subagent received apart from its session, so a rule reaches each of them. The delivery record did not follow: `knowledge.delivery.recorded` named the session and never the subagent.

`ruleReachBefore` reads those records to say how a broken rule had reached the agent. It took every delivery of the session as one context. A rule that only a subagent received read as held in full by the session, and a break by the session then read as a rule ignored, when it was a rule never delivered. The two need different repairs.

## Decision

1. **A delivery record names its context.** `knowledge.delivery.recorded` gains an optional `subagentDigest`: the sha256 of the provider's ID for the subagent whose context received the answer, or `null` for the session's own context. The ID itself is not recorded.
2. **A subagent's record names its own start.** ADR-0941 left `contextStartedAt` out of it, because a reader would have taken it for the session's. With the context named, the start is recorded too.
3. **Reach counts the session's own context only.** The judge reads the session's own lines and no subagent's, so every confirmed break is the session's. A delivery to a subagent never counts, nor does the start it names.
4. **A launch is the session's own.** It carries rules in the system prompt, which only the session's context has, so a launch below schema 34 is placed too.
5. **An unplaced record reads as unknown, where it matters.** Any other record without the field may have gone to either context. The reach is `unknown` when such a record could change it: it carried the rule, does not say its forms, or names a later start. Otherwise the answer stands. A rule the system prompt holds in full stays held.
6. **A prompt's memory recall says that it carried no rule.** It records an empty `ruleForms`. Without it, a recall would leave every later answer about the session unknown.
7. **Event schema 34 carries the field.** Schemas 1 through 33 refuse it. A writer below 34 records the delivery without it. Under ADR-0759, the release that ships the readers of 34 raises the writer target.

## Consequences

- A break after a rule only a subagent received reads `not_received`.
- Records written before schema 34 are not filled in. For a session that ran across the change, more answers read `unknown` than before, because the earlier ones were not proven.
- The rollback floor becomes the first release that reads 34.

## Not covered

- Breaks by a subagent. No judge reads its lines, so nothing says which rules it broke.
- Which subagent a digest names. The record tells contexts apart and does not list them.

## Verification

- `packages/repository-knowledge-runtime/test/rule-delivery-reach.test.ts`: each context, and each way an unplaced record can or cannot change the answer.
- `packages/repository-knowledge-runtime/test/rule-delivery-section.test.ts`: how the daily section shows the reach.
- `packages/repository-knowledge-runtime/test/knowledge-delivery-rule-forms.test.ts`: `knowledge-store-events.ts` writes the field from schema 34 and leaves it out below.
- `packages/schemas/test/knowledge-delivery-rule-forms.test.ts`: the field's shape, and the envelope versions that refuse it.
- `apps/cli/test/terminal-subagent-delivery.test.ts`: the hooks name the subagent and its start.
- `apps/cli/test/rule-break-reach.test.ts`: a rule only a subagent received, from the tool hook to the reach of a break.
- `apps/cli/test/terminal-memory-delivery.test.ts`: `apps/cli/src/terminal-memory-delivery.ts` records a recall as carrying no rule.

How many installed breaks this changes is unknown until a release with schema 34 is installed and its records are counted.
