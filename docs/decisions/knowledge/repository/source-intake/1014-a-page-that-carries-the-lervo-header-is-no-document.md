# ADR-1014: A page that carries the Lervo header is no document

Status: `accepted`
Decision date: 2026-12-27
Amends: [ADR-0524](0524-keep-user-documents-out-of-the-generated-publication-root.md) (a page with the generated header is Lervo's even when no generation recorded it)
Related: [ADR-0927](0927-keep-the-publication-ignore-rule-in-its-own-folder.md), [ADR-0975](../entrypoints/0975-own-a-root-entrypoint-only-while-its-bytes-are-recorded.md), [ADR-0990](../../maintenance/preparation/0990-prepare-only-what-an-edit-changed.md), `pli_372ffa428f553a468a783abb`, `pli_ccb84f69372aeea7251978cd`

## Context

Two parts of Lervo decide whose a file under the publication root is. The write plan reads the first line: a page that begins with the Lervo header is generated, and the plan may write it again. The scan used the paths the last generation recorded, and read every other file as a person's document.

A repository can hold generated pages with no record of them. One on the installed Mac committed `docs/knowledge/index.md` before the pages were ignored. Its convergence view has the page from Git and no generation record, because the record is host state. The scan made a document concept of the page, and the compiler made the index concept for the same path. The last lifecycle stage applied the plan, its lint found one error, `publication_path_conflict`, and the plan was rolled back. Every retry ended the same way, so maintenance of that repository stopped for good.

The failure record could not say this. It held `knowledge_apply_failed` with the message `knowledge_lint_invalid` and no cause.

## Decision

- The scan uses the write plan's test. A Markdown file under the publication root whose first line is the generated header is a Lervo page and never becomes a source, whether or not a generation recorded it (`packages/repository-knowledge/src/structural-publication-ownership.ts`, `packages/repository-knowledge/src/scanner-intake.ts`). `packages/repository-knowledge/src/generated-header-file.ts` reads only the header's length from disk.
- Without the header the file is a person's, and the scan reads it as their document. The page's bytes stay in the scan's fingerprint, so taking the header off, or putting it on, is a change that is scanned.
- An update that replaces single sources does not remove one. An edit that puts the header on a page therefore prepares the whole corpus again (`packages/repository-knowledge/src/edited-scan-sources.ts`).
- Root entrypoints keep their own rule: they are Lervo's only while their bytes are the recorded ones (ADR-0975).
- A page with the header that no generation records is still reported by lint as `publication_root_unmanaged_file`.
- When lint stops the last lifecycle stage, the failure is `knowledge_lint_failed` with the code and path of each finding, as for the other stages (`packages/repository-knowledge-runtime/src/lifecycle-final.ts`). `knowledge_apply_failed` keeps the error it wraps as its cause (`packages/repository-knowledge/src/apply.ts`).

### Alternatives

- Rebuild the generation record from the committed pages. Rejected: the record would claim a generation that this host did not make.
- Remove the committed pages from the repository. Rejected: the owner committed them, and Lervo does not delete them unasked.
- Exclude everything under the publication root from the scan. Rejected: a person's document there would disappear from knowledge without a word.

## Failure and privacy

No event or failure code is added. The recorded findings hold codes and repository paths, no file text. A page that disappears between the walk and the read fails the scan as a concurrent source change, like any other file.

The scan reads the header's length once more for each unrecorded Markdown file under the publication root. Recorded pages are left out before that read.

## Verification

- `packages/repository-knowledge/test/structural-publication-regeneration.test.ts`: marked pages without a record give a plan whose lint has no error; the same page without the header is a document.
- `packages/repository-knowledge/test/patched-corpus.test.ts`: gaining or losing the header scans again.
- `packages/repository-knowledge-runtime/test/lifecycle-publication-ignore.test.ts`: a whole pass ends over committed pages, and a lint stop names its finding.
