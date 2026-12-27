# ADR-1022: Name the documents that govern a file before it is edited

Status: `accepted`
Decision date: 2026-12-27
Amends: [ADR-0965](0965-answer-a-query-with-documents-and-their-best-passages-first.md) (the order of a query's answer)
Amended by: [ADR-1023](1023-let-any-current-document-that-names-a-file-govern-it-wherever-it-stands.md) (any current document that names the file, and what names it without governing it)
Related: [ADR-0903](0903-weigh-canon-that-names-only-a-directory-as-weak-evidence.md), [ADR-0556](0556-rank-canonical-documents-that-name-the-task-paths-first.md), [ADR-0862](0862-find-changed-code-no-canon-names-and-have-its-author-name-it.md), [ADR-0941](../../knowledge/store/delivery-evidence/0941-keep-what-each-subagent-received-apart-from-its-session.md)

## Context

Lervo knows which canonical documents name a file. It used that only to order a query's hits and to judge, after the turn, whether the agent had read them. It never told the agent.

On 2026-12-26 UTC, in `lervo`, 422 of 558 governing documents (76%) of 114 turns were not read before the edit. 306 of the misses could be rebuilt from transcripts: 110 stood in a query's list and were never opened, and 71 had been opened only before a compaction (`pli_08e5d2aa`).

A second look rebuilt 65 of the 114 turns; the other 49 have no transcript left and are unknown. Of 180 misses there, 63 were documents that name the edited file itself:

- In 15 of the 63, a query of the same context had named the file.
- In 63 of 63, a read or shell command had touched the file before the edit. Two of them used the Read tool, the others the shell.

So a query's answer can reach a quarter of these misses at most, and the first call that touches the file all of them.

## Decision

**Which documents.** Those that name the file itself. One that names only a directory above it says where the file is, not what decides it (ADR-0903), and is left out. A Markdown document governs itself, and a directory is no file one document decides, so neither gets a line. `documentsNamingFile` in `packages/repository-knowledge/src/document-governing-index.ts` is the one judgment, for both places below.

**In a query's answer.** After the count and what the knowledge could not cover, and before the hits, the answer names each existing target file with its documents: at most 8 files, and 5 documents for each, with the rest as a count. It counts the target files no canonical document names. Without a stored index it says `governing_index_missing`, never that no document names them. `--json` holds the same as `naming`.

**At the first call that reads or writes a file.** The pre-tool answer names the file's documents, once per file in each context. A subagent's context is its own, and a compaction empties what was told.

- It is the last notice to take room: it gets only what rules, memories, and other notices left, at most 1,500 characters. The every-reply rules still end the answer after it, as [ADR-0822](../../knowledge/store/0822-end-tool-answers-with-the-every-reply-rules-by-title.md) decides. A file that did not fit is not counted as told, so its next call names its documents.
- It never holds a call. A call held for another reason carries no line; its repeat does.
- Without a stored index the hook adds nothing. The query and the turn's own judgment say that the index is missing.
- The session's host-private state keeps at most 128 told files. A file dropped from it is told about again.

**What it proves.** Only that Lervo named the documents. Whether one was read is judged from the turn's calls, as before. That judgment does not change here, so a change in the measured share comes from what agents do and not from how it is counted.

## Measured

On a build of this change, not on an installed release:

- Reading and parsing the largest index in use, 266 KB, takes 0.7 ms at p50 and 1.1 ms at p95 over 199 reads. The target for the whole hook is 200 ms at p95.
- On the transcripts of 2026-12-26 in `lervo`, 1,575 of 10,014 calls would carry a line. A context would get 5 files and 1,472 characters at p50, 15 files and 4,031 characters at p95, and 27 files and 6,354 characters at most, over 410 contexts. This is an estimate from the paths written in the calls, not from the hook.

**Not shown.** That more documents are read before an edit is not known until one day on an installed release is counted the same way (`pli_9a939b36`).

## Rejected alternatives

- **Hold the first write until the documents are opened.** It would turn a reading aid into a gate, and an agent that knows the document from its context would be held for nothing.
- **Put the documents' text into the answer.** Documents are found on demand, not injected (ADR-0634). Text would also take the room that rules need.
- **Name the documents of the directories above too.** 117 of the 180 misses named only a directory. Such a document covers many files and rarely decides the one being edited.
- **Judge only the documents that name the file, in this change.** It would lower the count by counting differently, beside a change meant to lower it by reading. It is a separate change, reported apart.

## Verification

- `packages/repository-knowledge/test/document-governing-index.test.ts`: only a document that names the file itself.
- `apps/cli/test/governing-preference.test.ts`: unknown without an index, and no line for a directory, a document, or a missing file.
- `apps/cli/test/knowledge-query-output.test.ts`: the place in the answer, the bounds, and the unchanged reading of the hits.
- `apps/cli/test/terminal-governing-documents.test.ts`: the first read, a shell read, once per context, after a compaction, a subagent, a held write, and an answer without room.
