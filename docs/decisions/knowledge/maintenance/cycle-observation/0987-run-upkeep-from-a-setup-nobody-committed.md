# ADR-0987: Run upkeep from a Lervo setup nobody committed

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0942](0942-start-upkeep-from-the-branch-that-holds-the-setup.md) (what happens when no branch holds the setup)
Related: [ADR-0610](../0610-write-lervo-effects-only-on-the-base-branch-as-commits.md), [ADR-0687](../../store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md), [ADR-0912](../../repository/entrypoints/0912-rebind-the-instruction-bridge-in-the-change-that-rewrites-its-entrypoint.md), [ADR-0935](../../store/move/0935-keep-a-projects-knowledge-in-the-store-from-its-start.md)

## Context

`lervo init` writes the setup under `.lervo/` and commits nothing, because the repository belongs to its owner. ADR-0935 puts a new project's knowledge in the store at that moment. The knowledge store view, however, reads committed files only, so every upkeep cycle stopped with `knowledge_store_view_setup_uncommitted` until the owner committed `.lervo/`. No step of `lervo init` and no attention item asked for that commit.

With the installed 0.106.1 on 2026-12-25, a repository with one commit, set up by `lervo init --onboard` in an isolated home, stopped there on its first cycle. One of the eight projects registered on this Mac stopped with the same code at 22:50Z. Its setup files were never committed either.

## Decision

1. **When no branch the view may read holds the setup, the view takes it from the working tree.** The setup is every file under `.lervo/` that stays in a repository, is not ignored by Git, and does not belong to one checkout alone (`data/`, `state/`, and the delegation). The base commit is unchanged: the view still reads documents, code, and entrypoints only as committed.
2. **A committed setup always wins.** Once the base holds the policy, no uncommitted file enters the view. No command is needed for the change.
3. **The view still stops** with `knowledge_store_view_setup_uncommitted` in three cases: the checkout holds no policy; the checked-out commit holds the setup on a branch the view may not start from; or origin's default branch holds it. The first two end with a commit on the default branch, and the last with a pull.
4. **An instruction bridge record enters only when it binds committed entrypoint bytes.** One that binds an uncommitted `AGENTS.md` would be stale in the view, and every effect checked there would be refused (ADR-0912).
5. **A proposal for an uncommitted setup file keeps "no committed file" as its base.** Applying it compares that base with the working tree, so it reports a conflict and does not replace the owner's file.
6. **One checkout's own files are never a change of the view**, also where `.lervo/.gitignore` is older than one of them. The delegation Lervo copies into the view was listed as a change there.

`packages/repository-knowledge-runtime/src/uncommitted-knowledge-setup.ts` owns which files these are. `packages/repository-knowledge-runtime/src/knowledge-store-view-sync.ts` owns when they are used.

## States, privacy, and failure meaning

- No event, state, or code is new. The bytes go into the repository's own Git object store, under the view's ref, and are not pushed.
- Links are not followed. A file that disappears while it is read is left out, and the next cycle reads again.

## Alternatives rejected

- **Commit the setup for the owner.** Lervo makes no commit in a checkout (ADR-0708), and the owner may not want these files in the repository.
- **Ask the owner to commit it.** Upkeep would still not run in a new project until a person acts, and nothing about the knowledge needs that commit.
- **Read the whole working tree.** Unfinished text would become knowledge, which ADR-0610 rules out.

ADR-0942 rejected adding setup files to the default branch's commit. That was about a setup committed on another branch, together with documents the view would then lack. Here no branch has it, so no documents are missing.

## Consequences

- A project whose owner never commits `.lervo/` gets upkeep for its committed documents. Its uncommitted documents stay outside until they are committed.
- A setup file loses its executable bit in the view.
- A repository without any commit still has no view.

## Verification

- `apps/cli/test/knowledge-store-view-uncommitted-setup.test.ts` covers decisions 1 to 6. The stop for a setup on a branch the view may not start from, and the one for a setup on origin, stay in `apps/cli/test/knowledge-store-view-setup-branch.test.ts`.
- On 2026-12-25 at 23:28Z, one cycle of a build with this change ran in the repository that had stopped under 0.106.1. It ended with status `processed`, and `git status` in the checkout was the same before and after. The isolated home had no provider sign-in, so the one document that waited for normalization stopped at `provider_not_admitted`.
- Not measured yet: a cycle under an installed release that holds this change, and one that ends in a provider's result.
