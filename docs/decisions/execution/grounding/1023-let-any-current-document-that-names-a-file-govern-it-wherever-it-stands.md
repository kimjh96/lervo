# ADR-1023: Let any current document that names a file govern it, wherever it stands

Status: `accepted`
Decision date: 2026-12-27
Amends: [ADR-0552](0552-check-changes-against-the-canon-that-names-them.md) (which documents the governing index holds), [ADR-0862](0862-find-changed-code-no-canon-names-and-have-its-author-name-it.md) (which documents name a changed path), [ADR-1022](1022-name-the-documents-that-govern-a-file-before-it-is-edited.md) (which documents an agent is told of, and what the answer says of the rest)
Amended by: [ADR-1069](../../knowledge/documents/links/1069-keep-what-the-links-and-names-of-documents-answer-in-the-relation-web-store.md) (what a refresh does when the policy cannot be read)
Related: [ADR-0556](0556-rank-canonical-documents-that-name-the-task-paths-first.md) (the query order that reads the index), [ADR-0852](../../knowledge/store/0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md) (the verdict over selected documents)

## Context

The governing index held only documents in the folders that Lervo's default layout reserves, or that `document-layout.yaml` declares. Every other document was left out, and nothing said so.

That fits `lervo`, which keeps the default layout. A repository with its own layout got little or nothing. In private A, whose documents stand directly in `docs/`, no document governed any file. In private B the notes, and in private C those under `docs/design` and `docs/handoff`, were left out (`pli_441ce553`).

The cause is the direction of the rule: a document had to be in a known folder to govern, so each new layout would need one more folder in a list.

## Decision

**A current document governs the paths it names, unless a declared reason leaves it out.** `governingExclusion` in `packages/repository-knowledge/src/document-governing-index.ts` is the one rule, for the stored index and for a document edited in the turn:

- `historical`: it is no longer current (ADR-0464).
- `roadmap`: it names a path as delivery evidence, not as a rule over it (ADR-0552).
- `record`: it stands under a record root and says what was seen on its date. Declared canon under a record root, such as a decision record, still governs.
- `skill`: it reaches the agent as a skill.
- `path_full`: the path already has 16 governing documents.

**The repository declares its records.** The record roots are `documentFreshness.recordRoots` of the knowledge policy, which freshness already reads, and the layout's reserved trees that hold no canon. No repository name and no new folder list enters the code. A checkout without a policy has the default roots. A policy that cannot be read fails the refresh and keeps the last index, because an index made without the declarations would let records govern.

**A turn that could not be checked says so.** When the layout or the policy of a checkout cannot be read as a turn ends, its code paths are neither counted nor asked for. The turn keeps a fixed reason, `document_layout_unreadable` or `knowledge_policy_unreadable`. The health line counts such turns, and the session's next prompt names the reason and the file to correct.

**Declared canon comes first.** It takes the places of a path before other documents, so a document that starts to govern never displaces a declared one.

**What is left out is said.** The index keeps, for each path, the count of each reason and the first two documents. A query's answer shows them for each target file with the reason, and `--json` holds them as `naming.leftOut`. The notice at a file's first call does not, because its room is small and it is there to be read before the edit.

**A stored index is made again.** The link web's input digest now binds the record roots and the version of this rule, so an upgraded CLI does not keep an index of the earlier rule.

## Measured

On the source of this change, not on an installed release, on 2026-12-27. The working trees of ten repositories were read and nothing was written. Private ones are named by a letter. "Named" counts the files other than Markdown that at least one governing document names itself.

| Repository        | Files | Named before | Named after | Documents before | Documents after |
| ----------------- | ----- | ------------ | ----------- | ---------------- | --------------- |
| private A         | 4,592 | 0            | 417         | 0                | 9               |
| private B         | 1,164 | 41           | 125         | 18               | 111             |
| private C         | 5,560 | 5            | 158         | 3                | 56              |
| private D         | 3,580 | 979          | 985         | 98               | 103             |
| flemo             | 805   | 60           | 64          | 43               | 47              |
| private E         | 560   | 241          | 242         | 194              | 195             |
| lervo             | 8,686 | 1,475        | 1,475       | 418              | 418             |
| private F         | 1,352 | 65           | 65          | 72               | 72              |
| private G         | 755   | 12           | 12          | 9                | 9               |
| kimjh96.github.io | 53    | 0            | 0           | 0                | 0               |

- No file in the ten lost a document it had.
- A named file has 1 document at p50 in eight of them and 2 in private B; `kimjh96.github.io` has no named file. The most is 16, in private B, where 23 namings are left out as `path_full`.
- The largest index is 302 KB, up from 273 KB, against a bound of 4 MiB. Reading and parsing it takes 0.4 ms at p50 and 0.5 ms at p95 over 199 reads.

**Not shown.** The counts on an installed release, and whether agents read these documents, are not known yet.

## Limits

- A dated note governs until its repository declares its folder a record root. Private B has such notes. The answer names them as current documents, which is what the repository says they are.
- More documents can now come first in a query's order (ADR-0556), because it reads the same index.
- The turn's verdict still counts only documents the turn selected (ADR-0852). With more governing documents, its count of misses can rise without a change in what agents do. A comparison across this change must state that.

## Rejected alternatives

- **Add `docs/` or the found folders to the canonical folders.** The next repository would need its own entry.
- **Ask each repository to declare its folders first.** Nothing told anyone that a declaration was missing, so documents would stay left out unsaid.
- **Decide by the document's content whether it is a record.** It would be a guess where a declaration exists.

## Verification

- `packages/repository-knowledge/test/document-governing-index.test.ts`: any folder governs, each reason, declared canon first, and the bound of one path.
- `packages/repository-knowledge/test/document-record-roots.test.ts`: the defaults, a declaration, and a policy that cannot be read.
- `apps/cli/test/link-web.test.ts`: the index is made again when only the record roots change.
- `apps/cli/test/turn-governance.test.ts`: a document edited in the turn is judged by the same rule.
- `apps/cli/test/governing-preference.test.ts` and `apps/cli/test/knowledge-query-output.test.ts`: the reasons in the answer.
