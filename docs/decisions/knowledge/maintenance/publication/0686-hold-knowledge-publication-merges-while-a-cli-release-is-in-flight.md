# ADR-0686: Hold knowledge publication merges while a CLI release is in flight

Status: `accepted`
Decision date: 2026-11-30
Amends: [ADR-0603](../0603-derive-knowledge-publication-from-repository-policy-and-judge-it-by-content.md) (what stands before a merge)
Applies: [ADR-0615](../../../release/packaging/0615-version-the-ade-apart-from-the-cli.md) (nothing merges between a prepared CLI merge and its `v` tag), [ADR-0221](../../../release/packaging/0221-reviewed-cli-release-preparation.md) (reviewed release preparation)
Related: [cross-host ownership](../../../../specs/background-knowledge-convergence/runtime/ownership-and-activation/cross-host-ownership.md) (the `release_train` follower hold)

## Context

On 2026-11-29 the team froze merges to `main` for CLI 0.75.0. At 18:46:32Z knowledge publication merged #708 (`lervo/knowledge-outputs`) as `eacc55e93` through the owner's `gh` login. Release preparation then rebuilt candidate #778 from `f855d559d` to `db1f0058b`, and the release matrix ran again. The host's publication state (`status: merged`, pull request 708, `updatedAt` 18:46:15Z) shows that Lervo merged it, not a teammate.

The publisher already had one hold. While the owner host's release follower is paused, the merge gate answers `release_train`. That signal is local to the host, and the follower was not paused during the 0.75.0 preparation. The merge gate GitHub computes saw nothing either: no ruleset or protection describes a release freeze.

## Decision

### The signal comes from the repository

Before the publisher merges or enqueues a pull request that the forge would allow, it reads three signals, in this order:

1. **Untagged preparation on the base.** The newest commit on the fetched base whose author is exactly `lervo-release[bot]` and whose subject is exactly `chore(cli): prepare release` (among the newest 8 that `git log` matches) is not an ancestor of any of the remote's 16 newest `v*` tags. `git ls-remote --tags` lists the tags, so nothing is written to the checkout. This covers the window between a prepared merge and its tag, which ADR-0615 already freezes.
2. **Release candidate open.** An open pull request from this repository's `lervo/release-cli` into the base, which `reconcile-release-candidate.sh` creates.
3. **Release requested in a pull request.** An open pull request from this repository into the base carries the `release` label, which makes `release-pull-request.yml` push a preparation commit to its head.

These are the markers the release tooling already writes; Lervo defines no second rule. A test reads `scripts/release/lib/release-preparation-commit.sh`, `reconcile-release-candidate.sh`, `release-tag.mjs`, and `release-pull-request.yml`, and fails when they change the subject, author, branch, label, or tag form.

Any one signal holds the merge. The local Git signal is read first, so an untagged preparation costs no GitHub request. The two pull request reads are made only once the forge's own gate is `ready` or `queue`, which adds at most two `gh pr list` calls to a merge attempt.

### Outcome and failure meaning

`mergeKnowledgePublication` returns `{ status: "waiting", kind: "gate", reason }` before it calls the merge, and the publication keeps its pull request open:

| Reason               | Meaning                                                                                                                                      |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `release_in_flight`  | A signal above holds.                                                                                                                        |
| `release_unreadable` | A signal could not be read: `git log` or `git ls-remote` failed, a `gh pr list` call failed, or more than 50 labeled pull requests are open. |

An unreadable signal waits and never merges, because a merge cannot be undone and a later cycle reads the signals again. A tag commit that is missing locally does not count as containing the preparation. Every tag that matters is on the base the publisher has just fetched.

Both reasons follow the ADR-0602 gate schedule: 2 minutes, doubling to an hour. Once the schedule is spent, the wait becomes `knowledge_publication_waiting` attention, with an instruction for each reason. The publisher then reads it again only when a cycle runs for another reason, such as new knowledge commits. The attention item says how to end an abandoned release: close its pull request, remove the label, or tag the prepared merge. The wait record stores only the reason name, so no new state or event is added.

### Other repositories

The knowledge runtime serves any repository. A repository without a `lervo-release[bot]` preparation commit, a `lervo/release-cli` pull request, or a `release`-labeled pull request reads `clear`, and its merges behave as before.

The `release_train` follower hold stays. It answers from the forge's gate, before these signals are read.

## Consequences

- A knowledge publication can no longer move `main` during a CLI release, whichever host owns publication and whatever its follower state.
- A prepared release that is never tagged holds knowledge merges until someone tags it or closes the release pull request. The attention item says so.
- A repository that uses the `release` label for something else holds knowledge merges while such a pull request is open. Publication with `merge: never` is unaffected.

## Verification

- `packages/repository-knowledge-runtime/test/knowledge-publication-release-hold.test.ts`: covers each signal against a real bare remote, the no-op repository, look-alike commits, older tags, an unreadable remote and forge, the GitHub label query, and the pins to the release tooling. It also runs a publication that waits on `release_in_flight` with its pull request open and merges once the tag exists.
- `packages/repository-knowledge-runtime/test/knowledge-publication-merge-hold.test.ts`: covers both reasons for the `ready` and `queue` gates without a merge call, and checks that a closed forge gate reads no release signal.
- `apps/cli/test/knowledge-convergence-attention.test.ts`: covers the instruction for each release reason.
- On 2026-11-30, the read-only signal against this repository's `main` (`c4ac6ce01`, #778 merged, no `v0.75.0` tag yet) read `release_in_flight`.
