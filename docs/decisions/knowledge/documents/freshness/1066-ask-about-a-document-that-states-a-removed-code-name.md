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
3. **Removed means that the sources held it when the line was written.** For a name no source holds now, blame gives the commit that wrote each line stating it, and the sources of those commits are searched. Held for any line: `removed`, reported at the first such line, so a newer line with the name does not hide an older stale one. Held for none: `never`, and nobody is asked. When no line is known to be `removed` and blame or a shallow history cannot tell for one: `undated`. Shallowness is asked before and after the read, because a fetch can cut or complete the history in between.
4. **An assembled commit is not an author.** The knowledge store view adds one commit on the repository's own. Blame ignores it, and a document only that commit holds is undated.
5. **The finding carries the names.** `removedNames[]` holds each name, its line, the source that held it, and the commit that wrote the line. The evidence adds at most two commits that removed the name, with the removed lines. The provider then corrects the document or answers that it needs no change. The request is ready only when each name has an evidence item of its own. `withoutEvidence` lists the paths and names that have none, because two names of one source share its path.
6. **An answer holds for the names it saw.** A verified no-change answer records them as `answeredNames` for those document bytes. A name that goes later is asked about, and an edit that leaves a name in place is asked again.
7. **Cost follows the change.** Unchanged documents keep their mentions and verdicts, and unchanged sources are not read again. An `undated` verdict is kept until the cut of the shallow history moves or the repository's own commit holds other bytes of the document: nothing else can date the line. Dating stops after 20 seconds per observation. The documents left over are counted, keep the stage running, and make the observation incomplete.
8. **Bytes of files that may hold secrets are not evidence.** A file that the evidence policy bars, or whose name marks it as a possible secret, is neither cited as `heldIn` nor sent in a removal's diff. A removal's files come from Git's own NUL-separated list, and a renamed file must pass under both names. Only then is each one compared, blob against blob. The check reads such files on this host only to see that a name still exists. The predicate for paths stays as it is: it also decides which referenced files a document depends on, and barring files such as `budget-tokens.ts` there would leave the documents that refer to them unjudged. [ADR-1070](1070-give-every-suspect-document-its-turn-and-bind-a-judgment-only-to-what-it-read.md) applies the predicate for files to all evidence.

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

- On clones of 2026-12-28, the check finds 36 living documents with 61 names in this repository (`82d4d84bc1`) and 2 with 3 names in the axli repository (`480633a50`). Before, none of these names raised a finding.
- Most of these documents are finished roadmaps and specifications of parts that were removed or renamed. A roadmap that is over can leave by the existing `archive` operation.
- The check alone, 3 runs each on a busy host (load 13 to 16): 15.4 to 17.8 seconds here and 3.0 to 3.5 seconds for axli without kept state, and 0.12 to 0.13 and 0.07 to 0.10 seconds on the same commit with it.
- In a clone of depth 1, 294 names stay undated. The first observation took 8.3 to 9.7 seconds and the next one 0.10 to 0.11. With a limit of 3 seconds, three observations finished the work: 48, 28, and then 0 documents waited.
- Each such document costs provider calls within the existing daily budget of 150,000 tokens, so the first ones take several days.

## Limits

- This covers code names only. A path that a document mentions and the repository no longer holds is a separate finding, not made here.
- Names under 10 characters, one-word names, names in prose, and names inside a longer span are not checked.
- A stale line that was reworded after the removal counts as written then, so its name is `never`.
- A name written before its code existed, as in a design, is `never`, also when that code came and went later.
- A name that only a barred or possibly secret file held is not found.
- A name of another system that the sources once held, such as a field of a remote interface, is asked about once and settled by a no-change answer.
- A name that was answered, came back to the sources, and went again is not asked about a second time while the document's bytes stay the same.
- A removal shows at most 16 sources of one commit, the cited one first. A cited source that the commit renamed to a barred name gives no lines, only the commit.
- In a clone whose cut moves with every fetch, undated names are dated again after each one.
- `.git/info/grafts` and replace refs are not considered.
- A finding holds at most 16 names. The others follow once these are answered or gone.
- `lervo knowledge freshness confirm` answers suspicions, not a removed name, and the ADE does not show the check's health.
- Finding a document does not correct it. Whether corrections reach the repository is measured separately.

## Verification

- `packages/repository-knowledge/test/document-named-identifiers.test.ts`: which spans and lines count.
- `packages/repository-knowledge/test/document-code-names.test.ts`: verdicts in real Git repositories, assembled commits, shallow histories and a history cut during the read, names on several lines, kept answers, and barred sources.
- `packages/repository-knowledge/test/document-code-name-findings.test.ts`: findings, and an observation that is incomplete while documents wait.
- `packages/repository-knowledge-runtime/test/freshness-removed-names.test.ts`: evidence, possible secrets in renamed files and in paths with a space, answers, and recovery through the runtime cycle.
- `packages/repository-knowledge-runtime/test/freshness-document-pages.test.ts`: names and their evidence on every page.
- `apps/cli/test/knowledge-freshness-format.test.ts`: the status line for each value.
- Not measured yet: how many of these documents an installed release corrects.
