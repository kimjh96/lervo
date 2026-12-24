# ADR-0931: Observe the rules that end every answer

Status: `proposed`
Decision date: 2026-12-24
Amends: [ADR-0900](0900-settle-every-delivery-that-waits-to-be-observed.md) (which deliveries wait to be observed, and what settles a prompt's)
Related: [ADR-0728](../0728-carry-the-owner-rules-for-every-reply-in-the-session-system-prompt.md) (the rules for every reply), [ADR-0822](../0822-end-tool-answers-with-the-every-reply-rules-by-title.md) (titles on a tool answer), [ADR-0853](../0853-record-what-each-rule-delivery-carried-and-for-which-call.md) (the recorded forms), [ADR-0898](0898-link-each-observed-turn-to-its-knowledge-deliveries.md) (what a turn shows), [delivery](../../../../specifications/knowledge/knowledge-store/delivery.md#observing-injection-and-use), pli_b303caaabe3eb0c9d3a077e8

## Context

The rules for every reply end each prompt's answer in full. Their record says so in `ruleForms`, and ADR-0898 counts a rule sent in full as one the turn received. Nothing looked for them in the transcript, for two reasons:

- A prompt's record is written by its own path, which left nothing for the observer.
- The recorder of a tool answer left only the rules in `loadedRuleIds`, and the ending is not among them.

So a turn whose only full rules were these could never leave `not_observed_yet`. On the installed CLI, from 2026-12-23T06:24Z to 2026-12-24T06:24Z, 365 of 943 turns in two repositories read `not_observed_yet`, and 351 of the 365 had this cause.

## Decision

**A waiting delivery names the ending's rules apart.** Its file has an optional `endingRules`, each rule sent in full with its content hash. The observer looks for them as it does for `rules` and records them in the same `knowledge.delivery.observed`. A rule in both lists is recorded once, as `observed` when either text was shown.

**One not shown is `unknown` and is not sent again.** The session never counts an ending as delivered, since the next prompt carries it anyway. Nothing leaves the delivered set for it.

**A prompt's ending waits for a hook context.** Claude Code writes the prompt's own line before the context its hooks gave. Growth alone would settle the delivery before its context is written. It is settled once the transcript holds a hook context after the place where it stood before the answer, or after a day.

**The session's next prompt ends what can show it.** Only a context between this prompt's place and the next prompt's shows this one's rules. Without that end, a prompt whose context never came would read as `observed` from the next prompt's context, which carries the same rules. Once the transcript reaches the next prompt's place with no context between the two, the rules are `unknown`, without waiting a day. The next prompt is the first later one of the same session and transcript that waits to be observed. Its hook leaves the waiting file before it answers, so the observer lists the waiting files again after it reads the transcript, and every context it read has its prompt in that list. Only a prompt's ending has this end: a tool call's delivery is settled at its result, and a session start's context can be written after the first prompt's place.

**That place is the file's size before the prompt hook makes its context.** The prompt hook and the recorder use one function for it. A transcript that does not exist yet starts at 0.

**What went by title is not observed.** A tool answer names these rules by title, and a title is not the rule.

**A provider whose transcript Lervo cannot read leaves nothing to observe.** Its turns keep `delivery_not_observable`. So does a hook that does not name a transcript, whose turns keep `not_observed_yet`.

`loadedRuleIds`, the used share, and every event schema stay as they are.

## Rejected alternatives

- **Put the ending's rules in `loadedRuleIds`.** Each prompt would then count as a load, so the used share would fall with no change in use, and the session would treat the rules as delivered once.
- **Stop counting an ending as a full delivery in the turn's report.** The turns would leave `not_observed_yet` by saying less, though the rules were sent in full.
- **Settle a prompt when the transcript grows.** The prompt's own line would make its rules `unknown`.
- **Let any later context settle a prompt.** In three days of transcripts, 1 of 1,044 prompts had no hook context and 7 had only another program's. Each such turn would read as having received the rules.
- **Treat an unreadable transcript position as 0.** The text of an earlier prompt would then stand for this one's.

## Consequences

- Each prompt that ends with these rules writes one small file, which the next observer run removes. The limit of 2,048 per checkout is unchanged.
- Another program's prompt hook can write its context before Lervo's. An observer that runs between the two records Lervo's rules as `unknown`. How often this happens is not measured.
- A next prompt that left no waiting file ends nothing: its file could not be written, it did not read, or that prompt carried no such rule in full. A failed write is kept as the `delivery` step of `knowledge_observer_failed`. If the prompt before it also lost its context, a still later prompt's context can then show its rules. How often both happen is not measured.
- A run that settles a prompt lists the waiting files a second time for each transcript with a waiting prompt.
- The second tool hook group, `--every-reply`, records no delivery, so nothing of it is observed.
- After a rollback, an older observer does not know `endingRules`. It settles a prompt's waiting file with an observation that names no rule.

## Verification

- **Tests.** `every-reply-observation.test.ts` goes through the hooks for a prompt, a tool answer, and a session start. It covers rules shown, rules cut off, a prompt whose context never came before the next prompt's, a prompt that comes while the transcript is read, another session's prompt, titles only, unchanged usage counts, a provider that cannot be read, and a hook with no transcript. `terminal-knowledge-observation.test.ts` covers what settles an ending, where the next prompt ends it, and a rule in both lists, `terminal-knowledge-pending-observations.test.ts` the waiting file, and `knowledge-every-reply-rules.test.ts` which rules an ending carries in full. Each of 17 mutations of these decisions fails at least one test.
- **Installed day.** After a release that carries this record, count one day's turns by reason as before, against 365 `not_observed_yet` of 943 and the 351 of this cause.
