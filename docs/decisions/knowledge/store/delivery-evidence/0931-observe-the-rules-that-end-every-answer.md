# ADR-0931: Observe the rules that end every answer

Status: `accepted`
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

**A prompt's ending is shown by one context, which no other prompt shares.** Every prompt carries the same rules, so a context that holds them does not say whose it is. Its place does not say so either. Claude Code queues the prompts that come while a tool runs, answers all their hooks, and writes their contexts together afterwards. All of those contexts then lie past the place where the last of the prompts stood. The observer therefore pairs them:

- It takes only contexts that the transcript records as given by a prompt's hook, and that hold at least one of the prompt's ending rules whole.
- It goes back from the last context. Each one belongs to the latest prompt, before those already paired, whose place is not after it.
- The prompts are those of the same session and transcript that wait to be observed. A prompt's hook leaves its waiting file before it answers, so the observer lists the files again after it reads the transcript, and a prompt that came in between keeps its own context.

**It is settled once the model answered it, or a later prompt.** Contexts of queued prompts are written one by one, and an observer can read between two of them. The model's reply follows them all. Once a paired context has a reply after it, that prompt and every earlier one are settled: `observed` with a context, `unknown` without. A prompt with no context and no answered prompt after it waits, for a day at most.

**The adapter tells which contexts are a prompt's, and where the model replied.** `promptContexts` and `modelReplied` are optional in the reading contract. Without them, a prompt's ending is `unknown` after a day.

**That place is the file's size before the prompt hook makes its context.** The prompt hook and the recorder use one function for it. A transcript that does not exist yet starts at 0.

**What went by title is not observed.** A tool answer names these rules by title, and a title is not the rule.

**A provider whose transcript Lervo cannot read leaves nothing to observe.** Its turns keep `delivery_not_observable`. So does a hook that does not name a transcript, whose turns keep `not_observed_yet`.

`loadedRuleIds`, the used share, and every event schema stay as they are.

## Rejected alternatives

- **Put the ending's rules in `loadedRuleIds`.** Each prompt would then count as a load, so the used share would fall with no change in use, and the session would treat the rules as delivered once.
- **Stop counting an ending as a full delivery in the turn's report.** The turns would leave `not_observed_yet` by saying less, though the rules were sent in full.
- **Settle a prompt when the transcript grows.** Claude Code writes the prompt's own line before the context its hooks gave, so its rules would be `unknown`.
- **Let any later context settle a prompt.** In three days of transcripts, 1 of 1,044 prompts had no hook context and 7 had only another program's. Each such turn would read as having received the rules.
- **End what can show a prompt at the next prompt's place.** An earlier version of this change did. Of four prompts queued while a tool ran, it recorded the first three as `unknown`, though each had its context. In three days of transcripts, at most 28 of 1,360 contexts with these rules came in a batch and were not its last.
- **Treat an unreadable transcript position as 0.** The text of an earlier prompt would then stand for this one's.

## Consequences

- Each prompt that ends with these rules writes one small file, which the next observer run removes. The limit of 2,048 per checkout is unchanged.
- Another program's prompt context, before Lervo's or after it, neither shows a prompt's rules nor settles them.
- When several queued prompts carried the same rules and one context is missing, as many are `observed` as contexts came, but which prompt is `unknown` is a guess: the earliest that fits.
- A prompt whose hook ran before the context of an earlier, already answered prompt was written can take that context, and the earlier one is then `unknown`. How often this happens is not measured.
- A prompt with no waiting file, such as one whose file could not be written, still has its context in the transcript, and a waiting prompt before it that lost its own can take it. A failed write is kept as the `delivery` step of `knowledge_observer_failed`.
- A prompt the model never answered waits for the next answered prompt, or a day.
- A run that settles a prompt lists the waiting files a second time for each transcript with a waiting prompt.
- The second tool hook group, `--every-reply`, records no delivery, so nothing of it is observed.
- After a rollback, an older observer does not know `endingRules`. It settles a prompt's waiting file with an observation that names no rule.

## Verification

- **Tests.** `every-reply-observation.test.ts` goes through the hooks for a prompt, a tool answer, and a session start. It covers rules shown, rules cut off, prompts queued together, a prompt whose context never came, a prompt that comes while the transcript is read, another session's prompt, titles only, unchanged usage counts, a provider that cannot be read, and a hook with no transcript. `terminal-knowledge-observation.test.ts` covers what settles an ending, which prompt each context belongs to, and a rule in both lists, `terminal-knowledge-transcript.test.ts` and the adapter's `knowledge-reading.test.ts` what is read of a transcript, `terminal-knowledge-pending-observations.test.ts` the waiting file, and `knowledge-every-reply-rules.test.ts` which rules an ending carries in full. Each of 17 mutations of the pairing, and of what is read of a transcript for it, fails at least one test.
- **Installed day.** After a release that carries this record, count one day's turns by reason as before, against 365 `not_observed_yet` of 943 and the 351 of this cause.
