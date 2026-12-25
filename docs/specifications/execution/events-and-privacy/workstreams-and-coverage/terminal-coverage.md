# Terminal coverage

`lervo terminal coverage` is rebuildable. Preparation is diagnostic; managed delivery is unavailable without an adapter receipt; explicit reference is nullable when Stop output is unavailable; relevance is nullable without ground truth. No combined score exists.

Each observed turn reports `selectedCount`, `referenceCount`, and `pathMentionCount` from its closing event. Missing later counts remain null for historical events. When `referenceTelemetry` is `unavailable`, the last message was never read, so `referenceCount` and `pathMentionCount` are null, never the 0 the record holds. The report validates reference and path-mention counts against their event IDs. Compact pointers and query selections can produce path references with zero loaded documents. These references establish output-reference availability but do not change loaded-document delivery ratios. The CLI labels path mentions as a proxy and states that they prove neither reading nor reliance.

Each turn also reports `knowledgeUse`: which owner rules were injected and which the agent said it used, each with its evidence, or `unknown` with a reason. Injected and used documents stay `unknown`. [Turn knowledge use](../terminal-observations/turn-knowledge-use.md) defines the states and reasons.

The report, and `lervo terminal budget` over it, reads the newest prepared contexts it shows and then, for each of their runs, the terminal events from the oldest context shown to the run's end. A provider session is one run, and a turn can be recorded after its session's next prompt. Every event read is verified where it is read ([ADR-0507](../../../../decisions/execution/verification/0507-verify-event-history-at-the-point-of-use.md)); damage in events the report does not read is found by the complete check of `lervo doctor`, not by this report. A record of another run that names a shown context is never read, so it joins no turn, and what it claims stays missing.

Two reads still grow with more than the turns shown. `--provider` pages backward through every newer context until it has enough of that provider's, because the store has no index by provider; a provider with fewer turns than the limit costs a read of all contexts. `knowledgeUse` reads the knowledge store from the oldest linked turn shown to its end, because a delivery is observed after its turn.

Terminal coverage keeps resource meanings separate:

- Whole-task provider usage is always `unavailable` with `unmanaged_provider_usage_unobserved` because direct provider execution is outside the managed adapter boundary.
- Usage directly retained by the query-projection receipt is reported separately as `partial` with `accounting_descriptor_unavailable`; a missing receipt counter is `query_projection_usage_unavailable`.

Neither value is billed cost.
