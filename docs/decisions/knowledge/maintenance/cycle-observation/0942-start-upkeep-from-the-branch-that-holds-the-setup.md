# ADR-0942: Start upkeep from the branch that holds the Lervo setup

Status: `accepted`
Decision date: 2026-12-24
Amends: [ADR-0610](../0610-write-lervo-effects-only-on-the-base-branch-as-commits.md) (which branch the knowledge store view starts from while the default branch has no Lervo setup)
Amended by: [ADR-0987](0987-run-upkeep-from-a-setup-nobody-committed.md) (decision 4: a setup nobody committed is read from the working tree)
Related: [ADR-0935](../../store/move/0935-keep-a-projects-knowledge-in-the-store-from-its-start.md) (a new project's knowledge starts in the store), [ADR-0687](../../store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md)

## Context

ADR-0610 lets knowledge upkeep run while the checkout is on a feature branch. The knowledge store view then starts from the default branch, so unfinished feature text never becomes knowledge.

That rule assumes that the default branch holds the repository's Lervo setup, `.lervo/knowledge/policy.yaml` and the files beside it. In plen it does not. Lervo was set up on `fix/home-data-freshness`, its knowledge moved to the store from that branch, and the branch has not merged. Neither `main` nor `origin/main` holds the policy.

With the installed 0.105.17, plen's view was built on `origin/main`. Every cycle failed with `knowledge_source_unsafe`, 7 times between 12:51Z and 14:02Z on 2026-12-24. The code named a missing file inside Lervo's own view, not the cause.

The migration plan already records the branch the knowledge was moved from (`baseBranch`). Of the seven repositories on the store on this Mac, plen is the only one whose default branch lacks the policy.

## Decision

1. **The default branch comes first.** When it holds the policy, nothing changes from ADR-0610.
2. **Until then, the base is the branch the store was moved from**, as the applied migration plan names it, if that branch holds the policy.
   - On that branch, the view starts from the checkout's `HEAD`, the owner's unpushed commits included.
   - Elsewhere it starts from the branch's remote copy, or from the local branch when the move came from local commits or `origin` has no copy.
   - Document proposals are judged against the same ref, never `HEAD`, so an unpushed commit still settles none.
3. **Once the default branch gets the setup, it is the base again**, with no command. A checked-out local default branch can lack the setup after origin's copy got it. The view then starts from the ref that proposals are judged against, not from the older setup branch, and needs no pull.
4. **When neither holds it**, the view stops with `knowledge_store_view_setup_uncommitted`. The message names the commit it looked at, the missing file, and the next step: commit the `.lervo` files there. When origin's default branch already holds them, the next step is to pull it instead. That happens when the store was moved from local commits, so the local default branch with its own commits stays the base, and the setup branch is gone.

`packages/repository-knowledge-runtime/src/document-proposal-base.ts` owns the choice for the view and for proposals. `packages/repository-knowledge-runtime/src/knowledge-store-view-sync.ts` owns the named failure.

## States, privacy, and failure meaning

- `knowledge_store_view_setup_uncommitted` is a new failure code of the view. It carries a short commit ID and a repository-relative path, and no file content. The next cycle tries again by itself.
- A checkout is only read. No branch, index, or file in it changes.

## Alternatives rejected

- **Start from whatever branch is checked out when the default branch has no setup.** A second feature branch would become knowledge, which ADR-0610 rules out.
- **Search every branch for a policy.** Two branches could hold different setups, and nothing would say which one is right.
- **Build the view from the default branch and add the setup files.** The view would describe a commit that does not exist, and its documents would lack everything that came with the setup.

## Consequences

- plen's view starts from `fix/home-data-freshness`. Text on that branch counts as knowledge before it merges, because it is where the project's setup lives.
- While a local default branch without the setup is checked out and origin's copy holds it, the owner's unpushed commits on that local branch are not knowledge until it gets the setup.
- The change fence watches only the default branch's refs while the checkout is elsewhere. If the setup branch moves while the checkout is on a third branch, the view follows when another input starts a cycle. The same holds when origin's default branch moves while a local one without the setup is checked out.
- If the setup branch is deleted before it merges, upkeep stops with the code above.
- Each sync looks for the policy's path in Git twice, and at most five times when it finds the setup elsewhere or nowhere.

## Verification

- `packages/repository-knowledge-runtime/test/knowledge-store-view-setup-branch.test.ts` moves a repository whose `main` never held the setup and covers both checkouts, proposals, the return to the default branch, and the named failure. 4 of its 5 tests fail with the earlier code. The fifth fails when the default branch no longer comes first.
- The same file covers a local default branch that is behind origin's or has its own commits, both next steps of the named failure, a move from local commits, and a setup branch that lost the policy.
- Not measured yet: a cycle in plen under an installed release.
