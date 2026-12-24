# ADR-0927: Keep the publication ignore rule in its own folder

Status: `proposed`
Decision date: 2026-12-24
Amends: [ADR-0303](../canonicalization/0303-branch-safe-knowledge-reconciliation-and-canonicalization.md) (where the publication ignore rule is written)
Related: [ADR-0524](0524-keep-user-documents-out-of-the-generated-publication-root.md), [ADR-0525](../../maintenance/0525-bootstrap-knowledge-in-a-fresh-clone.md), [ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md), [ADR-0610](../../maintenance/0610-write-lervo-effects-only-on-the-base-branch-as-commits.md), [ADR-0775](../../../execution/orchestration/capability-packages/0775-keep-project-capability-packages-out-of-git.md), [ADR-0922](../entrypoints/0922-keep-no-instruction-bridge-for-an-ignored-entrypoint.md), `pli_4f570376e67c9ed5a2fad2f9`

## Context

The pages under the publication root (`docs/knowledge` by default) are generated, and each checkout rebuilds them, so Git ignores them. Lervo wrote that rule as a block in the repository's root `.gitignore`. When the file already existed, the layout plan held a change to a file the owner wrote.

Such a change is outside what background maintenance may write, so the lifecycle parks it as `user_owned_content`. Nothing later removes the need for it: every pass plans the same change and parks it again. One repository on the installed Mac has been in that state since CLI 0.105.13 was installed there on 2026-12-24. Its only open item is `exclude_rebuildable_publications` for `.gitignore`, and its status stays `knowledge_sources_parked`.

Git reads an ignore file in every folder. The rule does not need a file that belongs to the owner.

The folder is the policy's `publicationRoot`. The owner may name any folder there, including one that also holds their own documents, such as `docs`. The last lifecycle stage accepted an unreviewed plan only inside the literal `docs/knowledge` and the delegated folders, so with any other folder it stopped with `knowledge_authority_unavailable`.

## Decision

- `<publicationRoot>/.gitignore` is one more output of the structural compiler, written with the pages (`packages/repository-knowledge/src/projection-ignore.ts`). Its first line is `# lervo:generated publication-ignore-v1`. The other lines are the exact paths of this generation: itself and each page.
- The file ignores itself, so Git never carries it. Each checkout builds it with the pages, as it already builds them (ADR-0525). There is no commit for it, so there is none to undo and none that a stopped process can leave out.
- It lists paths, never a pattern for the whole folder. A document a person puts in the same folder under any other name stays visible to Git.
- A listed page can become a person's: they replace its text, and the first-line test then says it is theirs. Such a page blocks the generation plan with `knowledge_reconciliation_conflict`, so the plan cannot correct the list. Each discovery of the background lifecycle therefore first takes those names off the list, before any plan (`showPersonHeldPublicationPages`, called in `packages/repository-knowledge-runtime/src/baseline.ts`). A new generation leaves them out too. Git shows no change to an ignored file, so the change fence reads the first line of each listed page, and a replaced page starts a cycle (`packages/repository-knowledge-runtime/src/source-fingerprint.ts`).
- A file in that place whose first line is not Lervo's, or that is not a regular file, belongs to a person and is kept. The same first-line test as for a page decides this (`packages/repository-knowledge/src/structural-publication-ownership.ts`).
- When the publication root is the repository root, no file is written, because that `.gitignore` is the repository's own.
- Lervo no longer plans any change to an existing root `.gitignore`. Initialization still creates one with the block when the repository has none, and a block written earlier stays as it is.
- An unreviewed lifecycle plan is allowed by whose files it writes. When every changed file is Lervo's own generated one, in the managed roots or under the publication root, the writer may apply exactly that plan (`packages/repository-knowledge-runtime/src/lifecycle-plan-scope.ts`, `packages/repository-knowledge-runtime/src/convergence-write-scope.ts`, used by `packages/repository-knowledge-runtime/src/lifecycle-final.ts` and `packages/repository-knowledge-runtime/src/workforce.ts`). The folder itself is granted to no agent.
- The policy loader gives the publication root one spelling: `./docs/knowledge/` is read as `docs/knowledge` (`packages/repository-knowledge/src/policy.ts`). Claims and scopes compare paths as text, so two spellings of one folder made a writer's own page look outside its scope. Paths that an earlier generation recorded are read the same way.

### Alternatives

- Let background maintenance add its block to the root `.gitignore`. Rejected: Lervo does not change a file the owner wrote without being asked.
- Stop reporting the parked change. Rejected: the change would stay undone, and the generated pages would keep entering commits.
- Commit a `.gitignore` with `*` in the folder. Rejected after review: it hides a person's documents in a shared folder, returns after the owner removes it, and stays uncommitted when the process stops between the write and the commit.
- Add the publication root to the managed roots. Rejected: with `docs` this would give background work authority over a person's documents.
- Write the rule to `.git/info/exclude`. Rejected: that file belongs to the checkout's owner too, and linked worktrees share it.

## Failure and privacy

No event or failure code is added. The plan reason `exclude_rebuildable_publications` is removed. A plan that changes any file outside the rule above still stops with `knowledge_authority_unavailable`. If the ignore file cannot be read, planning fails and nothing is written. If the list cannot be corrected, the discovery fails with that error. While a materialization is running or waits for recovery, the list is left to the next check.

A person's text in a listed page is hidden from Git from the moment they save it until the next check. In that time `git status` does not show it, `git add` refuses it, and switching to a branch that tracks the same path overwrites it. The gap lasts while no background lifecycle runs for the checkout: Lervo is stopped, the repository is on hold, or the checkout is a linked worktree. On 2026-12-24, 0 of 11 linked worktrees of this repository held generated pages. A block that Lervo wrote earlier in the root `.gitignore` covers the whole folder, so there the text stays hidden, as before this decision.

## Consequences

- Each repository gets one new generation, because the compiler has one more output.
- A generated page that is already tracked stays tracked, and Lervo keeps committing its refreshes. Ignoring a path does not untrack it, and removing it from Git is a separate decision.
- An owner who wants Git to carry the pages adds them with `git add -f`, or keeps an ignore file of their own in the folder.
- Every fence reading adds the policy and the first line of each listed page. On a copy of the live folder with 11 pages it took 0.41 ms at the median and 0.82 ms at p95 over 300 readings.
- The file returns with the next build after someone deletes it, as a deleted page does. Neither becomes a commit.
- Where a person's ignore file is kept, new pages stay visible to Git unless that file or another rule covers them.
- A tracked page with uncommitted edits under a publication root other than `docs/knowledge` still counts as a person's change, so the effect waits for it.
- A malformed Lervo block in the root `.gitignore` no longer fails planning, because Lervo does not read that file here.

## Verification

- `packages/repository-knowledge/test/publication-ignore.test.ts`: four publication roots, a person's documents in the same folder, a page committed earlier, a person's ignore file, a link in its place, the repository root, a page a person replaced, and pages recorded under another spelling.
- `packages/repository-knowledge-runtime/test/generated-publication-scope.test.ts`: which plans the last stage may apply without a review.
- `packages/repository-knowledge-runtime/test/lifecycle-publication-ignore.test.ts`: the last stage with each root, after the owner removes the file, after a pass that stopped between the write and the end, and the cycle that a replaced page starts.
- `packages/repository-knowledge-runtime/test/lifecycle-publication-root.test.ts`: the whole worker, with its real assignment and claims, for a root outside the delegation.
- `apps/cli/test/upgrade-command.test.ts`: the example of a user-owned change is now a document move that rewrites the README.
- Installed result: unknown until a build with this change runs there. Then read whether that repository leaves `knowledge_sources_parked`.
