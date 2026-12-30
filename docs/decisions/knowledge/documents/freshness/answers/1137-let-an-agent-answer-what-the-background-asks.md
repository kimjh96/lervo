# ADR-1137: Let an agent answer what the background asks

Status: `accepted`
Decision date: 2026-12-30
Amends: [ADR-1064](../1064-let-an-agents-confirmation-answer-the-background.md) (its limit that `suspects` and `confirm` read only the checkout's store), [ADR-0940](../0940-keep-a-settled-suspicion-settled-when-its-set-is-dropped.md) (decision 1: an entry whose every reason is answered covers no older one), [ADR-1125](1125-ask-every-waiting-suspicion-of-a-document-in-one-question.md) (decision 1: reading the queue does not stop at such an entry)
Related: [ADR-0716](../0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md) (the queue and `confirm`), [ADR-1025](../1025-settle-a-stale-document-finding-in-one-reserved-turn.md) (how many findings a cycle admits)

## Context

The background asks about living documents from the knowledge store view. An agent who reads such a document and finds that it holds had no way to say so: `suspects` listed only what the checkout's own gates and turn ends raised, and `confirm` refused a document without an open entry there.

On 2026-12-30 this repository had 88 open findings. Two reads of the 86 that had evidence, against the code of that day, found 67 documents that hold and 8 that had a false statement. 78 documents were confirmed with the installed `confirm` in a copy: 39 were taken and 39 were refused with `freshness_not_suspect`. A document that `confirm` takes is also answered only for the paths its checkout entry names, so part of the background's question can stay open. The findings in the copy went from 88 to 73.

## Decision

1. **`lervo knowledge freshness suspects --background` lists the open questions of the view's queue**, each with an ID, its document, and every waiting reason. It reads the queue as the freshness stage does and writes nothing.
2. **A question is about what the view holds, and its ID stands for exactly that.** The view can hold documents and edits that no checkout has yet. The ID is made of the document's bytes in the view, the reasons, and the digest of every path they name at the view's HEAD. The list says in which folder to read them, and names what this checkout holds differently.
3. **`lervo knowledge freshness confirm --background <question-id>...` answers the listed questions.** A question whose document, reasons, or named paths changed since has another ID, so what nobody read is not answered. The confirmation is recorded in the checkout's store with what the view held, and the background applies it by content, as ADR-1064 decided: when the document or a named path changes later, it asks again.
4. **The form is explicit.** `confirm` without the flag answers what a change in this checkout made suspect, and says nothing about the background's other reasons. With the flag the agent states that it judged those reasons too, and the command prints each reason it answered.
5. **The answer settles nothing else.** Each recorded reason carries `answeredAt`. An entry whose every reason is answered decides nothing in the checkout's store: a suspicion that a commit or a turn raised there stays open, a turn that gives the answer is still asked about its own change, and the entry covers no older one when the store drops entries.
6. **Each question has its own result**, and the command returns 1 when any was not answered. No limit is set on the number of questions; entries are divided by the store's own bounds, on reasons and on paths. An answer is called confirmed only after the store holds it.

`packages/repository-knowledge/src/document-freshness-background-questions.ts` owns the questions, their IDs, and the answer. `packages/repository-knowledge/src/document-freshness-suspicion-queue.ts` says when an entry decides nothing, and `packages/repository-knowledge/src/document-freshness-suspicion-retention.ts` drops entries by it. `apps/cli/src/knowledge-freshness-background-command.ts` prints the results.

## States, privacy, and failure meaning

| Result                            | Meaning                                                                                                             |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `confirmed`                       | The answer is recorded. `stillAsked` counts the reasons that name no path, which no confirmation answers.           |
| `freshness_not_asked`             | No open question has this ID: the background applied an answer, or what it asks about changed. Nothing is recorded. |
| `freshness_answer_not_kept`       | The store did not hold the answer after it was written. The background asks again.                                  |
| `freshness_document_unreadable`   | The document is in the view and cannot be read. The list shows the question with every reason and without an ID.    |
| `freshness_no_background_view`    | The project has no view, so the form without the flag already covers what the background asks.                      |
| `freshness_suspicions_unreadable` | A store that decides the questions could not be read. The list is unknown, never empty.                             |

When the checkout cannot be compared with the view, `differs` is null and the list says so. The records hold paths, digests, times, and the session's digest, never file text.

## Alternatives rejected

- **Name the document, and bind the answer to this checkout's content.** The first version did. In review all 49 questions of this repository were called confirmed and 15 of them closed nothing, because the view held other content. For argo and axli no question could be answered, as the documents were only in the view. It also answered reasons that were raised between the list and the answer.
- **Let `confirm` answer the background without a flag.** It would close reasons the agent was never shown, which ADR-1064 rejected.
- **Write the answer into the view's store.** The resident owns that store, and a second writer would compete with its cycle.
- **Raise the number of findings a cycle admits.** Each finding still costs a question and a review by a model, for documents an agent has read anyway.

## Consequences

On 2026-12-30 a development build listed and answered every question of three real views. It only read them, and its answers went to a temporary store:

| Project | Questions | Reasons answered | Differ from the checkout | List   | Answer |
| ------- | --------- | ---------------- | ------------------------ | ------ | ------ |
| lervo   | 89        | 565 of 565       | 50                       | 465 ms | 144 ms |
| argo    | 19        | 30 of 30         | 19                       | 100 ms | 62 ms  |
| axli    | 2         | 3 of 3           | 2                        | 93 ms  | 42 ms  |

This shows that an answer reaches its question. It does not say that these documents hold: nobody read them for this count.

## Limits

- Nobody verifies a confirmation, as in ADR-0716. An agent that confirms without reading hides a stale document until one of its paths changes again.
- The list leaves out commits the resident has not checked yet. It also leaves out missing links and removed paths or code names, which only the stage's own observation finds; those end when the document no longer states them.
- The ID reads named paths at the view's HEAD, and the agent reads the view's folder. A file changed in that folder without a commit does not change the ID. Only Lervo writes there, and it commits what it writes.
- An answer reaches the view at its next freshness cycle. Until then the question stays on the list, so another agent can read and answer it once more. A checkout's store that drops the answer before that cycle loses it, and the background asks again.
- The command cannot tell which copy an agent read. When the checkout differs, the list names the paths and the folder to read them in.
- A version before this decision reads such an entry as a confirmation of the whole document in the checkout. After a rollback it can hide an older open suspicion there from `suspects`, from `confirm`, and from the end of the turn that gave the answer, until the store drops the entry.

## Verification

- `packages/repository-knowledge/test/document-freshness-background-questions.test.ts`: the list, the answer and a later change, a question that changed after it was listed, a checkout that differs from the view, the checkout's own suspicion, also in a full and in an old store, the turn that answers, reasons without a path, a question over one entry's bounds, an answer that the store did not keep, and an unreadable document or store.
- `apps/cli/test/knowledge-freshness-background-command.test.ts`: what both forms print and return, with each failure.
- Not measured yet: how many findings the command closes under an installed release.
