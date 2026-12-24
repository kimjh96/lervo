# ADR-0927: Keep the publication ignore rule in its own folder

Status: `proposed`
Decision date: 2026-12-24
Amends: [ADR-0303](../canonicalization/0303-branch-safe-knowledge-reconciliation-and-canonicalization.md) (where the publication ignore rule is written)
Related: [ADR-0524](0524-keep-user-documents-out-of-the-generated-publication-root.md), [ADR-0525](../../maintenance/0525-bootstrap-knowledge-in-a-fresh-clone.md), [ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md), [ADR-0610](../../maintenance/0610-write-lervo-effects-only-on-the-base-branch-as-commits.md), [ADR-0775](../../../execution/orchestration/capability-packages/0775-keep-project-capability-packages-out-of-git.md), [ADR-0922](../entrypoints/0922-keep-no-instruction-bridge-for-an-ignored-entrypoint.md), `pli_4f570376e67c9ed5a2fad2f9`

## Context

The pages under the publication root (`docs/knowledge` by default) are generated, and each checkout rebuilds them, so Git ignores them. Lervo wrote that rule as a block in the repository's root `.gitignore`. When the file already existed, the layout plan held a change to a file the owner wrote.

Such a change is outside what background maintenance may write, so the lifecycle parks it as `user_owned_content`. Nothing later removes the need for it: every pass plans the same change and parks it again. One repository on the installed Mac has been in that state since CLI 0.105.13 was installed there on 2026-12-24. Its only open item is `exclude_rebuildable_publications` for `.gitignore`, and its status stays `knowledge_sources_parked`.

Git reads an ignore file in every folder. The rule does not need a file that belongs to the owner.

## Decision

- The rule lives in `<publication root>/.gitignore`, inside the folder that holds only what Lervo generates (ADR-0524). It ignores everything in the folder except itself, so a commit carries it to every clone.
- The layout plan creates the file only when Git would keep a new generated page there. It asks with `git check-ignore --no-index`, which answers for the rule alone. A page that an earlier version committed therefore does not hide a rule that is present.
- When a rule of the repository's own already covers the pages, nothing is written. This holds for the block an earlier version put in the root `.gitignore`, which stays as it is.
- An ignore file that is already in the folder is kept, whoever wrote it.
- The file is Lervo's own output. A plan that only creates it is `ready`, needs no review, and becomes a commit that can be undone (ADR-0610).
- Lervo no longer plans any change to an existing root `.gitignore`. Initialization still creates one with the block when the repository has none.
- The scan leaves the file out of the knowledge sources, and lint does not report it as an unmanaged file.

### Alternatives

- Let background maintenance add its block to the root `.gitignore`. Rejected: Lervo does not change a file the owner wrote without being asked.
- Stop reporting the parked change. Rejected: the change would stay undone, and the generated pages would keep entering commits.
- Write the rule to `.git/info/exclude`. Rejected: a clone would not have it.

## Failure and privacy

No event or failure code is added. The plan reason `exclude_rebuildable_publications` is removed. If Git does not answer within its limit, planning fails and nothing is written. Outside a Git work tree, or when Git refuses the question, no file is planned.

## Consequences

- A generated page that is already tracked stays tracked, and Lervo keeps committing its refreshes. Ignoring a path does not untrack it, and removing it from Git is a separate decision.
- A repository that keeps its rule elsewhere pays one more `git check-ignore` for each layout plan. One with the new file pays one `lstat`.
- A malformed Lervo block in the root `.gitignore` no longer fails planning, because Lervo does not read that file here.

## Verification

- `packages/repository-knowledge/test/publication-ignore.test.ts`: an owner's file without the rule, a page committed earlier, a rule that is already there, an ignore file already in the folder, and a folder outside Git.
- `packages/repository-knowledge-runtime/test/lifecycle-publication-ignore.test.ts`: lifecycle verification commits the file and does not park.
- Installed result: unknown until a build with this change runs there. Then read whether that repository leaves `knowledge_sources_parked`.
