# ADR-1137: Let an agent answer what the background asks

Status: `accepted`
Decision date: 2026-12-30
Amends: [ADR-1064](../1064-let-an-agents-confirmation-answer-the-background.md) (its limit that `suspects` and `confirm` read only the checkout's store)
Related: [ADR-0716](../0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md) (the queue and `confirm`), [ADR-1025](../1025-settle-a-stale-document-finding-in-one-reserved-turn.md) (how many findings a cycle admits), [ADR-1125](1125-ask-every-waiting-suspicion-of-a-document-in-one-question.md) (every waiting suspicion of a document is one question)

## Context

The background asks about living documents from the knowledge store view. An agent who reads such a document and finds that it holds had no way to say so: `suspects` listed only what the checkout's own gates and turn ends raised, and `confirm` refused a document without an open entry there.

On 2026-12-30 this repository had 88 open findings. Two reads of the 86 that had evidence, against the code of that day, found 67 documents that hold and 8 that had a false statement. 78 documents were confirmed with the installed `confirm` in a copy: 39 were taken and 39 were refused with `freshness_not_suspect`. A document that `confirm` takes is also answered only for the paths its checkout entry names, so part of the background's question can stay open. The findings in the copy went from 88 to 73.

## Decision

1. **`lervo knowledge freshness suspects --background` lists the open questions of the view's queue**, one line for each document with every waiting reason. It reads the queue as the freshness stage does and writes nothing.
2. **`lervo knowledge freshness confirm --background <path>...` answers them.** For each document it records a confirmation in the checkout's store with the digest of every path the question names. The background applies it by content, as ADR-1064 decided: when the document or a named path differs at HEAD, it asks again.
3. **The form is explicit.** `confirm` without the flag answers what a change in this checkout made suspect, and says nothing about the background's other reasons. With the flag the agent states that it judged those reasons too, and the command prints each reason it answered.
4. **The answer settles nothing else.** Each recorded reason carries `answeredAt`. An entry whose every reason is answered decides nothing in the checkout's store: a suspicion that a commit or a turn raised there stays open, and a turn that gives the answer is still asked about its own change.
5. **Each document has its own result**, and the command returns 1 when any was not confirmed. No limit is set on the number of paths; entries are divided by the store's own bounds.

`packages/repository-knowledge/src/document-freshness-background-questions.ts` owns the list and the answer. `apps/cli/src/knowledge-freshness-background-command.ts` prints them.

## States, privacy, and failure meaning

| Result                            | Meaning                                                                                                                                   |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `confirmed`                       | The answer is recorded. `stillAsked` counts the reasons that name no path, which no confirmation answers.                                 |
| `freshness_not_asked`             | The view's queue has no open question about the document. Nothing is recorded.                                                            |
| `freshness_document_missing`      | This checkout does not have the document. Nothing is recorded.                                                                            |
| `freshness_document_unreadable`   | The document is there and could not be read. Nothing is recorded, and the list keeps every reason of one that cannot be read in the view. |
| `freshness_no_background_view`    | The project has no view, so the form without the flag already covers what the background asks.                                            |
| `freshness_suspicions_unreadable` | A store that decides the questions could not be read. The list is unknown, never empty.                                                   |

When the digests cannot be read, the confirmation is recorded and `confirmed_paths_unreadable` says that it answers no later question. The records hold paths, digests, times, and the session's digest, never file text.

## Alternatives rejected

- **Let `confirm` answer the background without a flag.** It would close reasons the agent was never shown, which ADR-1064 rejected.
- **Write the answer into the view's store.** The resident owns that store, and a second writer would compete with its cycle.
- **Raise the number of findings a cycle admits.** Each finding still costs a question and a review by a model, for documents an agent has read anyway.

## Consequences

A replay on copies of both stores, with the same 78 documents, listed 73 questions, confirmed 63 documents, and found 15 that were not asked, in 6.1 seconds. The findings went from 73 to 14: the 8 documents with a false statement and 6 that state a removed name. This was measured on copies with a development build, not with an installed release.

## Limits

- Nobody verifies a confirmation, as in ADR-0716. An agent that confirms without reading hides a stale document until one of its paths changes again.
- The list leaves out commits the resident has not checked yet. It also leaves out missing links and removed paths or code names, which only the stage's own observation finds; those end when the document no longer states them.
- An answer reaches the view at its next freshness cycle. A checkout's store that drops the answer before that cycle loses it, and the background asks again.
- A version before this decision reads such an entry as a confirmation of the whole document in the checkout, so after a rollback it can hide an older open suspicion there until the store drops the entry.
- The answer covers the paths as this checkout has them. A checkout behind the view's HEAD can therefore record an answer that does not apply.

## Verification

- `packages/repository-knowledge/test/document-freshness-background-questions.test.ts`: the list, the answer and a later change, the checkout's own suspicion, the turn that answers, reasons without a path, a question over one entry's bound, and an unreadable store.
- `apps/cli/test/knowledge-freshness-background-command.test.ts`: what both forms print and return, with each failure.
- Not measured yet: how many findings the command closes under an installed release.
