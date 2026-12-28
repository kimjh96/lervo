# ADR-1066: Ask about a document that states a removed code name

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0716](0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md) (section 5: a fourth reason for a provider call)
Related: [ADR-1064](1064-let-an-agents-confirmation-answer-the-background.md) (what answers a queued suspicion), [ADR-0687](../../store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md) (the store view's assembled commit)

## Context

A suspicion starts from a change: a path, command, or document that a living document names has changed. A document that names a function, field, or event code without its file has no such connection. When the code goes, nothing asks about the document, and a removal no check saw is never looked at again.

A read-only review on 2026-12-28 read 12 living documents of this repository that had no finding: 2 were stale and 1 partly. On `52775b7fd8`, 114 of 886 living documents stated 360 identifiers that no source holds. Git history showed that sources had once held 91 of them, and never the other 269.

So absence alone is not evidence. A name may belong to a proposal, another system, or an example.

## Decision

1. **State decides, not a change.** Each observation judges what the commit holds. A name whose removal nobody checked is found as well.
2. **A code name is a whole code span.** It has at least 10 characters in camelCase, PascalCase, or snake_case, with an optional trailing `()`. Spans in fenced blocks, record identifiers that end in a hash, and lines that already record a removal or history do not count. Records are left out, as ADR-0716 decided.
3. **Removed means that the sources held it when the line was written.** For a name no source holds now, blame gives the commit that wrote the line, and the sources of that commit are searched. Held there: `removed`. Not held: `never`, and nobody is asked. When blame or a shallow history cannot tell: `undated`. Shallowness is asked before and after the read, because a fetch can cut or complete the history in between.
4. **An assembled commit is not an author.** The knowledge store view adds one commit on the repository's own. Blame ignores it, and a document only that commit holds is undated.
5. **The finding carries the names.** `removedNames[]` holds each name, its line, the source that held it, and the commit that wrote the line. The evidence adds at most two commits that removed the name, with the removed lines. The provider then corrects the document or answers that it needs no change.
6. **An answer holds for the names it saw.** A verified no-change answer records them as `answeredNames` for those document bytes. A name that goes later is asked about, and an edit that leaves a name in place is asked again.
7. **Cost follows the change.** Unchanged documents keep their mentions and verdicts, and unchanged sources are not read again. Dating stops after 20 seconds per observation. The documents left over are counted, keep the stage running, and make the observation incomplete.
8. **Bytes of files that may hold secrets are not evidence.** A file that the evidence policy bars, or whose name marks it as a possible secret, is neither cited as `heldIn` nor sent in a removal's diff. The check reads such files on this host only to see that a name still exists. The general evidence predicate stays as it is: it also decides which referenced files a document depends on, and barring files such as `budget-tokens.ts` there would leave the documents that refer to them unjudged.

`packages/repository-knowledge/src/document-named-identifiers.ts` owns which spans are code names, `packages/repository-knowledge/src/document-code-name-sources.ts` which names the sources hold, `packages/repository-knowledge/src/document-code-name-history.ts` the verdicts, `packages/repository-knowledge/src/document-code-name-state.ts` what is kept, and `packages/repository-knowledge/src/document-code-names.ts` the check. `packages/repository-knowledge/src/document-freshness-evidence-path.ts` owns which files may be cited or sent, and `packages/repository-knowledge-runtime/src/freshness-name-removal.ts` reads the removal for the evidence.

## States, privacy, and failure meaning

`lervo knowledge freshness status` shows the last cycle's check:

| Value              | Meaning                                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `read`             | The check finished. `waitingDocuments` were not dated yet, and `undatedNames` have no writing commit Git can tell.        |
| `unavailable`      | The check stopped with `freshness_code_names_unreadable` and a detail. The number of such documents is unknown, not zero. |
| none (older state) | The status says that the last cycle did not observe it.                                                                   |

Waiting documents and an unavailable check make the observation incomplete, so a missing finding is not taken as resolved. Only waiting documents keep the stage running by themselves. An unavailable check runs again after the next change or the next day, because repeating it at once would fail the same way.

`.lervo/state/knowledge/freshness-suspicions/code-names.json` holds names, paths, blob and commit identifiers, and verdicts. It is private, holds no file text, and can be rebuilt from Git. The finding reason is `code_name_removed`, its source `code_name_missing`. Both are additive.

## Alternatives rejected

- **Ask about every name no source holds.** On the data above, 269 of 360 names were never held.
- **Search the whole history for each name.** One pass took 637.6 seconds here. It would also ask about a line written after the removal, which may describe it.
- **Follow moved lines across files (`git blame -C`).** It found no further name in the measured documents.
- **Check at the commit gate only.** It would miss every removal that has already happened.

## Consequences

- On copies of the store views of 2026-12-28, the check finds 34 living documents with 57 names in this repository (`82d4d84bc1`) and 2 with 3 names in the axli repository (`480633a50`). Before, none of these names raised a finding.
- Most of the 34 are finished roadmaps and specifications of parts that were removed or renamed. A roadmap that is over can leave by the existing `archive` operation.
- The check alone, 3 runs each on a busy host (load 14 to 20): 16.9 to 21.9 seconds here and 3.9 to 5.5 seconds for axli without kept state, and 0.19 to 0.26 and 0.11 to 0.28 seconds on the same commit with it. One run here reached the 20-second limit with 11 documents left, and the next one finished them in 2.4 seconds.
- Each such document costs provider calls within the existing daily budget of 150,000 tokens, so the first ones take several days.

## Limits

- This covers code names only. A path that a document mentions and the repository no longer holds is a separate finding, not made here.
- Names under 10 characters, one-word names, names in prose, and names inside a longer span are not checked.
- A stale line that was reworded after the removal counts as written then, so its name is `never`.
- A name written before its code existed, as in a design, is `never`, also when that code came and went later.
- A name that only a barred or possibly secret file held is not found.
- A name of another system that the sources once held, such as a field of a remote interface, is asked about once and settled by a no-change answer.
- `.git/info/grafts` and replace refs are not considered.
- A finding holds at most 16 names. The others follow once these are answered or gone.
- `lervo knowledge freshness confirm` answers suspicions, not a removed name, and the ADE does not show the check's health.
- Finding a document does not correct it. Whether corrections reach the repository is measured separately.

## Verification

- `packages/repository-knowledge/test/document-named-identifiers.test.ts`: which spans and lines count.
- `packages/repository-knowledge/test/document-code-names.test.ts`: verdicts in real Git repositories, assembled commits, shallow histories and a history cut during the read, kept answers, and barred sources.
- `packages/repository-knowledge/test/document-code-name-findings.test.ts`: findings, and an observation that is incomplete while documents wait.
- `packages/repository-knowledge-runtime/test/freshness-removed-names.test.ts`: evidence, answers, and recovery through the runtime cycle.
- `packages/repository-knowledge-runtime/test/freshness-document-pages.test.ts`: names and their evidence on every page.
- `apps/cli/test/knowledge-freshness-format.test.ts`: the status line for each value.
- Not measured yet: how many of these documents an installed release corrects.
