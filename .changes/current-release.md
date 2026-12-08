<!-- lervo-release package="@lervo/cli" version="0.96.0" schema="1" -->

## What's changed

- A failed terminal hook's stage record keeps its closed failure reason; the event allowlist dropped it, so no failed hook recorded why it failed.
- A Stop hold no longer asks to write a shown message again: every hold asks only for actions the turn left undone, and a break of the conversation-language rule is counted, never held, in the hold, the violations report, and the attention item.
- Give a freshness candidate's second cross-check round its own budget, so a two-round edit at the generation bound gets both rounds
- lervo work and workspace start refuse work other than a review where it runs on Codex (a codex agent, or a conversation whose lead runs on Codex or cannot be read) when an owner rule's work_record point is deny codex_implementation, and record the refusal
- Tell a conversation who gave, who holds, and the title of each record a turn named as its next steps, so the ADE draws the line whole when the turn ends
- The knowledge host's cycle cost line names each owner-turn step in its own scope (instruction capture, rule scope, rule enforcement, turn judgment, rule report, rule repeats, agent memory), so the step that spends host CPU can be found.
- The Lervo debt health line no longer claims Lervo retries every held item; a captured decision waits for an agent, so the line names lervo application attention --json for what clears each
