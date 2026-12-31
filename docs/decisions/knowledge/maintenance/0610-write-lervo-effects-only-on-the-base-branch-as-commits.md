# ADR-0610: Write Lervo effects only on the base branch, as commits

Status: `accepted`
Decision date: 2026-11-22
Amended by: [ADR-0708](../store/0708-remove-pre-store-knowledge-code-and-keep-only-the-one-way-move.md) (no publication carries an effect commit; Lervo stops committing to a repository on its own)
Amends: [ADR-0561](../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) (every effect lands as its own commit), [ADR-0478](../../coordination/sync/0478-renew-each-delegation-with-one-writer.md) (the delegation stays untracked)
Amended by: [ADR-0704](../../operations/services/continuous-integration/0704-check-a-push-on-the-host-first-integrate-on-github-main-and-run-the-full-suite-once-per-tree.md) (the base branch follows its remote copy, and holds effects on top of the owner's commits)
Amended by: [ADR-0942](cycle-observation/0942-start-upkeep-from-the-branch-that-holds-the-setup.md) (while the default branch has no Lervo setup, the view starts from the branch the store was moved from)
Amended by: [ADR-1158](cycle-observation/1158-end-a-base-branch-move-that-was-cut-before-starting-another.md) (a move that was cut is ended before the next one)

## Context

On 2026-11-22, three owner checkouts held Lervo's bytes as uncommitted changes: Mac axli (detached HEAD), Mac plen and WSL plen (feature branch `fix/home-data-freshness`). The bytes were:

- the terminal hook launcher;
- `.lervo/knowledge/document-layout.yaml` and the instruction bridges;
- the Lervo block of `AGENTS.md`;
- generated owner rules;
- the convergence delegation.

Some were 3 weeks old. Four paths left them there:

- An upgrade or background stage applied a generated-only (`ready`) plan without a commit. ADR-0561 committed only reviewed effects.
- The terminal integration stage wrote the launcher and hook files without a commit.
- A host without Hub coordination wrote an applied owner rule and left the commit to the owner.
- ADR-0478 meant the delegation to be untracked, but only `lervo init` writes the ignore line. Older repositories still tracked it, so every renewal left it modified.

Committed effects had a second flaw. They landed on whatever branch was checked out, so Lervo's commits could enter the owner's feature-branch pull request.

## Decision

### Only the base branch receives Lervo's effects

`checkoutOnBaseBranch` decides whether Lervo may write and commit its own effect in a checkout:

- The base is the remote default branch the clone recorded in `refs/remotes/origin/HEAD`, when the branch it names still exists.
- Without that, the base is a local `main`, then `master`.
- When none exists, the checked-out branch is the only line of work and qualifies.
- A detached HEAD never qualifies.
- A directory outside Git, or a repository whose HEAD has no commit yet, has no branch work to protect and qualifies. There a generated-only effect applies without a commit, as before; a reviewed effect still needs one.

Off the base branch, nothing is written. The work waits and lands once the checkout is back on the base branch:

- `knowledgeEffectPreflight` returns `commit_unavailable` with detail `not_on_base`, and `applyCommittedKnowledgeEffect` refuses before it applies.
- A knowledge resident cycle runs on. Only its stages that commit here wait; see [Maintenance that commits nothing here does not wait](#maintenance-that-commits-nothing-here-does-not-wait).
- `lervo upgrade` plans the knowledge stage as `lervo_debt` whenever the effect preflight would hold its commit, and skips it on apply for the same reason. The reason is `not_on_base`, the convergence owner verdict (such as `convergence_owner_elsewhere` on a host another host owns convergence for), or `git_unavailable_or_busy`. Plan and apply share `knowledgeStageWaitReason`. A reviewed plan outside Git or before the first commit waits as `repository_not_committable`, because it has no undo commit to land as; a generated-only plan there applies as is. The apply skips only a stage the plan would apply, now or after an earlier stage (`deferred`), or showed as debt for that same wait. When it skips one, it releases `upgrade_knowledge` records held as `commit_unavailable`, since the plan now carries that wait. A stage that is current or held for another reason runs as before. In v0.31.1 the plan checked only the branch, so on Mac flemo, a host that does not own convergence, the stage stayed `safe_apply` and each apply skipped it. The follower then reported the repository as unconverged. It plans the terminal integration stage as Lervo debt whenever its preflight holds: `not_on_base`, another `commit_unavailable` detail, `paths_uncommitted` or `owner_hold`. The other stages still apply.
- Stored owner-rule candidates stay stored, whether the resident or `lervo knowledge instruction intake` would apply them.

### Maintenance that commits nothing here does not wait

Until 2026-12-24 the whole resident cycle stopped off the base branch, and on a base branch with the owner's own commits. It returned `busy` with `repository_not_on_base` or `repository_base_has_other_commits`. That was right while every stage committed here. Since [ADR-0687](../store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md) and [ADR-0708](../store/0708-remove-pre-store-knowledge-code-and-keep-only-the-one-way-move.md), convergence, freshness, and back links write only the knowledge store view and the store, so the stop protected nothing there. It cost axli 452 of its 457 cycles in the three days to 2026-12-24, and plen 17 of 17, while each owner worked as usual (pli_9a5e84de).

- The cycle and the retention-only slice no longer ask for the branch. Each stage asks for its own write route.
- The knowledge store view starts from the checkout's `HEAD` on the base branch, the owner's own commits included. On another branch or a detached `HEAD` it starts from the base branch, so unfinished feature text never becomes knowledge. That is the branch document proposals are judged against, or the local base branch when `origin` names none. While the default branch has no Lervo setup, it is the branch the store was moved from ([ADR-0942](cycle-observation/0942-start-upkeep-from-the-branch-that-holds-the-setup.md)). While the checkout is elsewhere, the change fence also reads that branch's ref files, with no Git process.
- Practice still writes and commits a skill file while the repository holds its knowledge, so there it waits with the same two reasons, and looks again every 30 minutes. It asks for no usage review that it could not carry out.
- The effect preflight, the upgrade stages, and rule application keep the rule above. Nothing here writes, commits, or moves the owner's checkout.

### Every effect lands as its own commit

Generated-only plans no longer skip the commit:

- A background lifecycle plan without review, whether layout, instruction bootstrap, bridge or knowledge migration, runs the same preflight and lands through `applyCommittedKnowledgeEffect`. Its notice reads `not required: only Lervo-generated bytes changed`.
- In the CLI, the `ready` layout plan, the `ready` instruction bridge and the structural knowledge migration apply through `applyGeneratedEffect`. It runs the same preflight and commit as a cross-checked effect.
- The terminal integration stage commits the launcher and hook files Git would carry after its post-apply verification, with effect `terminal_integration`. Ignored host-local hook files need no commit, so they never hold the stage, even on a host that does not own convergence. The upgrade re-inspects the stage at apply time and reports a commit that did not land.
- A single host commits an applied owner rule as a Hub owner does.

Lervo's own commits skip the owner's commit hooks (`--no-verify`). A hook that formats or rejects them would otherwise leave an applied effect uncommitted, or roll it back and hold it forever.

Two effect kinds are added: `knowledge_migration` (`docs: refresh the generated repository knowledge`) and `terminal_integration` (`chore: refresh the Lervo terminal hook launcher`).

### The delegation becomes host-local in older repositories

[ADR-0708](../store/0708-remove-pre-store-knowledge-code-and-keep-only-the-one-way-move.md) ended this commit in its step 2; only the restore below remains. Until then, on the base branch, the resident's `keepConvergenceDelegationHostLocal` made one `Lervo Knowledge` commit. The commit adds `knowledge/convergence-delegation.json` to `.lervo/.gitignore` and removes the delegation from the index. A private index builds it, so the owner's other staged entries are neither captured nor changed. The file stays on disk. The ref moves only from the HEAD the commit was built on.

Pulling that commit makes Git delete the file in another checkout. The delegation loader therefore keeps a copy of the last delegation it read under `.lervo/state/knowledge/`. The loader restores that copy only when the delegation is missing, ignored and absent from HEAD, and the last commit touching its path is the untracking commit. It restores once per such commit, so a later removal by the owner stands. A delegation Lervo did not untrack is never restored. A failed untracking attempt puts `.lervo/.gitignore` back as it was, removing it if Lervo created it.

### The base branch follows its remote copy (ADR-0704)

Effects still commit on the local base branch, but that branch is no longer a second line of history. Where the clone has a remote copy, Lervo keeps the local branch at that copy plus its own commits. The hold below and the alignment both read `origin/<base>`, the remote this decision already resolves the base from. A clone whose remote has another name gets no hold and no alignment, and the rule above applies to it unchanged.

- **Lervo's commits** are non-merge commits that `Lervo Knowledge` both authored and committed. Any other commit there is the owner's, unless the remote copy holds its change by content: every path it touched has the same bytes on both, as after a squash merge. A merge always counts as the owner's.
- **No effect on top of the owner's commits.** While the base branch holds an owner's commit, `checkoutOnBaseBranch` does not qualify the checkout. The effect preflight returns `commit_unavailable` with detail `base_has_other_commits`, and practice waits with `repository_base_has_other_commits`. The rest of the resident cycle runs. A branch Git cannot read is held the same way. The knowledge store migration, a command the owner runs, still commits on top of them, because it serves a checkout whose own `main` is ahead (pli_b0304b57). Without a remote copy, the rule above is unchanged.
- **When the branch moves.** The convergence owner aligns the branch after each resident cycle. It first fetches only the base branch, as a workspace start does: an explicit refspec, no tags, no `FETCH_HEAD`, and no Git maintenance. A failed fetch is a hold, `fetch_failed`. It then aligns from that remote-tracking ref, so each cycle's effects land on the branch the previous cycle aligned. [ADR-0708](../store/0708-remove-pre-store-knowledge-code-and-keep-only-the-one-way-move.md) retired knowledge publication, which ran the alignment until then; the alignment no longer reads publication state.
  - A branch with nothing the remote lacks fast-forwards.
  - Otherwise Lervo replays its own commits that the remote does not hold by patch onto the remote copy, in a temporary worktree, as `Lervo Knowledge` with each commit's own committer date. A pick the remote already holds is dropped.
  - The move is `reset --keep`, so an uncommitted edit or an untracked file that differs from what the move would write at its path stops it. Lervo never merges. The reflog entry reads `lervo: keep the base branch at its remote copy`.
  - A file that already holds what the move would write does not stop it. Git judges a path by its index entry, so until 2026-12-29 such a file held the branch unless it was staged; one held lervo's own checkout 127 commits behind (pli_997b7311). Only after a refused reset, Lervo compares every path the move changes by content, mode, and link target. When none differs, in the file or staged, it gives the index entries of the matching files the target's and resets again. It writes no file, and a second refusal puts the entries back. One path that differs, or two paths that one file answers for on a disk that ignores case, holds the branch with nothing changed. Two short gaps remain, because Git offers no lock across these steps. Other content staged at a matching path between the comparison and the end of the move leaves the index, while the file keeps its bytes. A commit that lands after the last look at `HEAD` leaves the branch with its files; the reflog keeps it. The plain move had the second gap too, and the index write makes it longer; by how much is unknown.
  - A move that drops or replays commits rewrites the branch the owner has checked out. The record `.lervo/state/knowledge/local-base.json` keeps it as `localBaseMove: {from, to, replayed, at}`, and attention shows `knowledge_publication_local_base_moved` with the undo, `git reset --keep <from>`. It shows until `lervo knowledge convergence owner acknowledge`, which records the move's `to`; the next rewrite replaces it. A fast-forward drops nothing and is not reported.
- **What stays as it is.** The branch stays where it is when it holds an owner's commit or a merge (`other_commits`), when a replay conflicts (`replay_conflict`), when `reset --keep` refuses (`local_changes`), or when the fetch fails (`fetch_failed`). The record keeps the hold as `localBase: {reason, head, since}`, and attention shows it as `knowledge_publication_local_base_held` with what to do. The same hold keeps its first head and time, and a move or a current branch removes it. A failed alignment, or one off the base branch, keeps the previous record.
- **Network and credentials.** Only the one fetch reaches the network; a failed fetch leaves the branch and shows `fetch_failed`. Lervo's own commits that the remote lacks stay on the local branch; ADR-0708's step 2 ended those commits for background stages.

New hosted workspaces no longer replay these commits; they start from the upstream tip ([Lervo ADE sessions](../../../specifications/execution/product-surfaces/ade-sessions.md)).

### Publication neither repairs nor blocks an effect commit

The publication scope governs convergence outputs. An effect commit, one whose `Lervo-Effect` trailer names a known effect kind, was authorized by its own plan and is its own undo. The scope therefore neither repairs nor blocks it; a tool-owned path still fails. In v0.31.0 the repair judged effect commits by the scope too. In a fixed-roots scope it restored the ignore line of the untracking commit, the next cycle untracked the delegation again, and flemo received 14 such commits on 2026-11-22 before a repository hold stopped them. A generated launcher or `AGENTS.md` refresh outside such a scope would have looped the same way at each upgrade.

## Consequences

- An owner who stays on a feature branch defers only the effects Lervo commits there, until they return to the base branch. The checkout switch wakes the resident. A base branch that only a fetch moved is noticed at the resident's next reconcile, and Lervo itself fetches it only while the checkout is on it.
- The existing uncommitted copies in Mac axli, Mac plen and WSL plen stay until the owner discards or keeps them. The next run on the base branch applies the same plans again as commits.
- An explicit owner command such as `lervo knowledge revert` still commits where the owner runs it.
- No event, attention item or wire format changes. `commit_unavailable` already carried a free-form detail, and the new effect kinds are new trailer values.
