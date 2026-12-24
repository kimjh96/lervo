# Migration from a checkout's own base branch

Status: `active`
As of: 2026-12-03

This page defines how [the knowledge store migration](migration.md) runs when the owner never pushed the base branch. One case started it: axli's local `main` held 64 owner rules, and GitHub's `main` held 46. Planning read GitHub's copy, so 18 rules would have been left out (`pli_b0304b57`).

## Which base the plan reads

Planning fetches the base branch from the remote, then reads the local branch of that name when it holds commits the remote's copy lacks. It reads the local branch even when the remote also holds commits the local branch lacks, because the owner works on what was never pushed. If the fetch fails, planning still proceeds as long as the local branch exists. Otherwise the plan reads the remote's copy, as before.

An open publication pull request targets the remote's base branch, so a local plan reads that pull request's own changes against the remote's copy, never against the local branch. The two can have diverged long ago. Read against the local branch, rules the remote added and the owner later retired locally would look like the pull request's own and return. That nearly happened in axli (`pli_decf54ef`). If the remote's copy cannot be fetched, the pull request is a blocker. A pull request that changes a file the remote's base holds and the local branch deleted, such as a rule the owner retired locally, is a blocker too (`knowledge_store_migration_publication_retired_locally`), because importing the change would bring the rule back.

A plan read from the local branch records `baseSource: local`. A plan read from the remote has no such field, so its plan ID does not change. A local plan also lists the knowledge files only the remote's copy holds, which it does not move. In axli those were retired rules; anywhere else, the owner should look at them before applying.

## Apply without a push

A local plan opens no pull request and pushes nothing. Apply first imports the items, then verifies the store. If any check fails, apply stops and commits nothing.

After verification passes, the cleanup lands as one Lervo commit on the checkout's base branch. It goes through the same guard as Lervo's other repository effects: the owner's hold, the base branch, and no uncommitted work on the paths it writes. Its subject is `chore: move Lervo knowledge to the Lervo store`. Its trailers are `Lervo-Effect: knowledge_store_cleanup` and `Lervo-Effect-Plan: <planId>`, with `-r<n>` added from the second cycle on.

The commit changes only bytes Lervo manages:

- it deletes the moved files;
- it sets `knowledge.authority: store` in `.lervo/knowledge/policy.yaml`.

The commit needs two conditions:

- The checkout must hold the plan's base. If it does not, the commit waits.
- The repository's knowledge must still be what the store imported. A planned file that was deleted or changed, a companion that changed in any way, or a file the move would take that the plan does not name all stop the commit. This commit hands authority to the store, so a rule added after the plan would stay in the repository with no reader, and a rule retired after it would apply again. The commit names the file and says to restore the plan and apply again.

In every case apply fails with `knowledge_store_migration_cleanup_held`. Running apply again finds an earlier cleanup commit by its trailers and changes nothing.

A held commit, including one the guard holds, such as behind a stale Git index lock, comes after the store took the authority and recorded `verified`. So `verified` alone does not mean the moved files left the checkout. While no commit with this cycle's trailers is on `HEAD` or on the plan's base branch, `lervo upgrade` reports its knowledge store stage as `current` with reason `knowledge_store_cleanup_pending`: the store already serves the knowledge, and the cleanup waits for a request ([ADR-0935](../../../decisions/knowledge/store/move/0935-keep-a-projects-knowledge-in-the-store-from-its-start.md)). Once the hold clears, `lervo upgrade --knowledge-store --apply` reports `knowledge_store_cleanup_resume` and applies the plan again, which makes the commit. `lervo knowledge store apply` does the same. A checkout on another branch is not pending when its base branch holds the commit.

## Links in the owner's documents

Lervo never rewrites links in documents the owner owns, because invariant 5 is not traded for a reversible commit. For each such document that links to a moved file, Lervo stores one document proposal of kind `canonicalization`. The proposal holds the links rewritten as `lervo:<kind>/<item-id>`. The repository's own `main` is the base for these proposals, so they are pending there.

The owner's list shows a single item, `knowledge_links_proposed`, whatever the number of documents. The item names the documents, the plan, and the time the oldest proposal was stored. The owner applies or declines each proposal with `lervo knowledge proposal apply|decline`. The item clears once no proposal waits.

## Restore

Restoring a local plan writes one local commit too, as `Lervo-Effect: knowledge_store_restore`. Every path the cleanup commit changed goes back to its bytes before that commit, and the backup and anything the store changed since apply are written over them. If a path changed again after the cleanup, restore refuses and names it, so the owner's edit is never overwritten. When no cleanup commit was made, restore writes only what the store changed since apply.
