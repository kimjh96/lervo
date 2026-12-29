# ADR-0935: Keep a project's knowledge in the store from its start

Status: `accepted`
Decision date: 2026-12-24
Amends: [ADR-0687](../0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md) (who runs the move), [ADR-0708](../0708-remove-pre-store-knowledge-code-and-keep-only-the-one-way-move.md) (a repository that has not moved, and when the way back is removed)
Applies: [ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) (cross-check, reversible effect, notice)

## Context

Owner rules, learned skills, and document upkeep work only in a repository whose knowledge is in the Lervo store. ADR-0687 let one agent move seven known repositories, one at a time. ADR-0708 then removed what served a repository that had not moved, and left the move to someone who runs `lervo upgrade --apply --knowledge-store`.

Nobody runs that command in a project Lervo did not know then. On 2026-12-24, a project started with `lervo init --minimal` on CLI 0.105.15, in an isolated home, had `repository` authority and an empty store. `lervo knowledge rules` said that its knowledge had not moved. Attention listed five items, and none named the move. On the owner's Mac, 7 of 11 projects were in the store.

The command was also more than such a project needs. It moves the knowledge and removes the moved files from the repository in one step. The second half changes the user's files, and a pull request for it needs a signed-in `gh`. That is why the whole step waited for a person.

## Decision

1. **Two halves.** The host half plans the move, writes a byte-exact backup, imports the knowledge into this host's store, sets the authority to `store`, and verifies. It writes nothing in the repository, its remote, or its forge. The cleanup half removes the moved files and sets the policy's authority. It changes the repository.
2. **Lervo runs the host half by itself**, at `lervo init` with onboarding, when `lervo project add` adopts a folder that already has Lervo, and at a routine `lervo upgrade --apply`, the host follower's included. Lervo reports a move that copied files as an effect notice or an upgrade notice, with `lervo knowledge store restore --plan <planId>` as its undo.
3. **The cleanup half stays deliberate.** Only `lervo upgrade --apply --knowledge-store` runs it, for one repository, against the plan it showed. Until then the moved files stay where they are and readers use the store. An unasked cleanup is not debt.
4. **A project with nothing to clean up is finished at once.** When the plan moved no file and the policy file holds exactly the text `lervo init` writes, `lervo init` writes `knowledge.authority: store` into that file. No user text is in it. (Amended 2026-12-28: the file's bytes decide, not whether the same run created it. A run that fails on a full disk leaves its policy file, and the next run must finish that project too. A committed policy that nobody changed gets the line as well when `lervo init` moves that project's knowledge. Amended 2026-12-29: a `lervo init` that finds the knowledge already moved writes the line too, when that move took no file and passed its checks. Before, a run whose only failure was this write left the policy unnamed for good.) A restore sets that policy back to `repository`, because no cleanup commit exists to revert.
5. **What Lervo does not move by itself:**
   - a repository whose knowledge was restored from the store (`knowledge_store_restored`): someone chose its files;
   - one whose policy says `store` while this host's store never held it (`knowledge_store_empty_host`): it needs an import, not an empty store;
   - a folder outside Git (`knowledge_store_outside_git`): it has no base branch to read, and Lervo does not run `git init` in a folder it was not asked to;
   - one whose checkout holds a knowledge file that differs from the base branch (`knowledge_store_migration_checkout_differs`). A rule that only the working tree or an unmerged branch holds would stop applying, so the move waits until the base branch has it. A file Git ignores counts: `git status` does not show it, but delivery read it. A record Lervo itself wrote and nobody committed does not hold the move (decision 9).
6. **A remote or a commit is not required.** The base is the remote's default branch as the clone recorded it, else a local `main` or `master`, else the checked-out branch. A repository without a commit anywhere is read as an empty tree. The forge is asked only when the remote holds the old publication branch, so a host without a signed-in `gh` can move.
7. **A move that could not happen is visible.** It never fails the command around it. `lervo init` and the upgrade receipt give its code, and attention keeps `knowledge_store_migration_pending` with the command that tries again. A restored project is named too when its policy still says `store`.
8. **The way back stays** while Lervo runs the move by itself. An automatic effect needs an undo, so step 5 of ADR-0708, which removes `lervo knowledge store restore`, waits for a decision that gives the move another one.
9. **Lervo's own untracked records move from the folder** (amended 2026-12-25). Before the move, upkeep wrote normalization and lineage records into the checkout and left them for a commit. On 2026-12-25, 2 of the 8 repositories on the owner's Mac could not move for that reason alone: 36 records (2 and 34), and no owner rule. The plan now takes such a file from the checkout, with its bytes and no Git history, when all of this holds:
   - its kind has a proof of authorship in `packages/repository-knowledge/src/knowledge-record-authorship.ts`: the record is valid at its path, its ID is the one Lervo derives, and its bytes are the YAML form Lervo writes. Normalization and lineage records have one. Owner rules, learned skills, and every other kind have none;
   - the base branch never deleted that path, so a leftover copy does not bring a dropped record back. Lervo (`packages/repository-knowledge-runtime/src/knowledge-store-migration-checkout.ts`) asks every commit, those a merge brought in and the merges themselves included. A shallow clone does not hold the whole history, so there the record holds the move as `knowledge_store_migration_history_shallow` until `git fetch --unshallow`. Lervo asks whether the clone is shallow before and after it reads the history, and counts it as whole only when both answers say so. A fetch that completes or cuts off the history in between then holds the move once more instead of passing a short answer as whole;
   - its lineage agrees with the lineage the base branch holds. Untracked lineage moves together or not at all.

   Everything else still holds the move, a tracked record with a local edit included. A value the ID does not cover, changed by hand without changing the YAML form, passes the proof. The store and the backup keep those exact bytes.

## Consequences

- A new project keeps and delivers the owner's rules from its first conversation, and an older one from its next routine upgrade.
- A repository can stay for a long time with its knowledge in the store and the old files still in Git. Lint names that state (`knowledge_authority_pending`), and an edit to such a file changes nothing that Lervo delivers.
- The records of decision 9 stay in the folder, because the cleanup removes only what the base branch holds. After the cleanup, lint names each as `knowledge_moved_item_reappeared` until someone deletes it. A restore puts back one that is missing and keeps one that changed.
- A folder outside Git still has no move, so it keeps no owner rule. `lervo init` and `lervo upgrade` name that code until it is a repository.
- Background upkeep also needs a continuity policy on the host. A host that never had one gets none from this decision; [ADR-0939](../../../coordination/hosts/0939-start-knowledge-upkeep-with-a-hosts-first-project.md) gives it one with its first project.

## Rejected alternatives

- **Name the command more loudly.** Attention would then ask every new user to run a step that has no decision in it.
- **Run the whole step automatically.** It would commit to, or open a pull request in, a repository the user did not ask Lervo to change.
- **Commit Lervo's untracked records first, or ask the user to.** The first writes in a repository nobody asked Lervo to change. The second asks a person to keep files that only Lervo wrote and reads.
- **Take every untracked knowledge file.** A rule someone is still writing would become a stated rule.
- **Read rules from the repository's files again.** ADR-0708 removed that second source so that a rule has one place.

## Verification

- `packages/repository-knowledge-runtime/test/knowledge-store-host-move.test.ts`: the host half, its blockers and holds, deletions a merge or a shallow clone hides, and repositories without a remote, a commit, or a forge, and rules Git ignores.
- `packages/repository-knowledge/test/knowledge-record-authorship.test.ts`: which records Lervo can prove its own.
- `apps/cli/test/knowledge-store-plan-format.test.ts`: the plan output counts the records taken from the checkout.
- `packages/repository-knowledge-runtime/test/knowledge-store-migration-restore.test.ts`: a restore takes `store` out of a policy no cleanup wrote, and puts back a record no commit held.
- `apps/cli/test/knowledge-store-onboarding.test.ts`: `lervo init`, also after a start that failed, a policy that could not be written, a policy somebody changed, a move that took files or failed its checks, `lervo project add`, and a restore of a project started in the store.
- `apps/cli/test/knowledge-store-host-move-stage.test.ts` and `apps/cli/test/upgrade-knowledge-store-stage.test.ts`: the upgrade step with and without the flag.
- In the installed product: a project started with that release has `store` authority, and a rule stated in its first conversation is delivered in the next turn. This is not measured yet.
- On 2026-12-25, a read-only run of the new proof over the two waiting repositories took 36 of 36 records and left 0 blockers. The move itself has not run there yet.
