# ADR-0686: Hold knowledge publication merges while a CLI release is in flight

Status: `superseded` by [ADR-0708](../../store/0708-remove-pre-store-knowledge-code-and-keep-only-the-one-way-move.md) (knowledge publication is retired)
Decision date: 2026-11-30
Amended by: [ADR-0712](../../../operations/services/continuous-integration/0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md) (the tag names the preparation commit, so intent merged before it no longer leaves a version untagged; an agent's `gh pr merge` reads the same signals)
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

Any one signal holds the merge. The local Git signal is read first, so an untagged preparation costs no GitHub request.

Signal 1 is read in every repository, with or without the release workflows: a preparation commit by `lervo-release[bot]` with that exact subject is specific enough on its own. Signals 2 and 3 are read only where the fetched base carries `.github/workflows/release-preparation.yml` or `.github/workflows/release-pull-request.yml`. Each path is checked with `git cat-file -e` on the base's remote-tracking ref (`refs/remotes/<remote>/<base>`), never on the working tree. Git exits 128 for a path the commit lacks; signal 1 has just read that same ref, so 128 means the workflow is absent. Without those workflows, a `lervo/release-cli` branch or a `release` label means nothing about a CLI release, so `gh` is not called. Where they exist, the two pull request reads are made only once the forge's own gate is `ready` or `queue`. That adds at most two `gh pr list` calls to a merge attempt.

### Outcome and failure meaning

`mergeKnowledgePublication` returns `{ status: "waiting", kind: "gate", reason }` before it calls the merge, and the publication keeps its pull request open:

| Reason               | Meaning                                                                                                                                                                                                                                                                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `release_in_flight`  | A signal above holds.                                                                                                                                                                                                                                                                                                                       |
| `release_unreadable` | A signal could not be read: `git log`, `git cat-file`, or `git ls-remote` failed, a `gh pr list` call failed with forge class `unknown` or `invalid_response`, or more than 50 labeled pull requests are open. A classified forge failure, such as `auth` or `rate_limited`, is not a wait: it fails the merge with its own `failureClass`. |

An unreadable signal waits and never merges, because a merge cannot be undone and a later cycle reads the signals again. Three kinds of error read as unreadable: a Git failure (`KnowledgePublicationGitError`), an invalid forge response (`InvalidResponse`, or a `KnowledgePublicationForgeError` of class `invalid_response`), and a forge failure without a class (`unknown`).

Every other error fails the merge step as `knowledge_publication_merge_failed`, and nothing merges:

- **A classified forge failure**, such as `rate_limited`, `auth`, `network`, or `not_installed`, keeps its class in the failure detail, such as `gh find exit 4 auth`. The existing paths then apply: a transient class backs off at 2 minutes, doubling to an hour, and `auth` raises the credential notice.
  A network failure therefore takes one of two paths by where it happens: a `network` failure from `gh` fails the merge step, while a failed `git ls-remote` reads as `release_unreadable`. Either way, nothing merges.
- **Any other error**, such as a `TypeError`, is a defect. It is not transient, so a defect never hides behind a wait. A tag commit that is missing locally does not count as containing the preparation. Every tag that matters is on the base the publisher has just fetched.

Both reasons follow the ADR-0602 gate schedule: 2 minutes, doubling to an hour. Once the schedule is spent, the wait becomes `knowledge_publication_waiting` attention, with an instruction for each reason. The publisher then reads it again only when a cycle runs for another reason, such as new knowledge commits. The wait record stores only the reason name, so no new state or event is added.

### When a hold ends

- **Signals 2 and 3** end when the release pull request closes, merged or not, or loses the `release` label. A merged release pull request then holds through signal 1.
- **Signal 1** ends only when a `v*` tag contains the preparation. The preparation is already on the base, so closing a pull request does not end it. If any `.changes/*.yaml` intent lands on `main` between the prepared merge and its tag, the tag plan in `release-tag.mjs` blocks with `release_intent_unconsumed`, and that version is never tagged. The hold then lasts until the next release's tag, which contains the older preparation. To end it sooner, tag the prepared merge commit with its own version.

The attention item says the same.

A hold that ends is noticed at the next publication cycle. The host release follower (`lervo host upgrade --follow`) starts that cycle for holds that a release ends, as follows:

- On its existing release poll, the follower checks whether the newest published CLI release differs from the `lastSeenTag` it recorded. If it does, the follower reads the publication state of each repository registered on the host.
- For each repository whose wait is a gate wait with reason `release_in_flight`, it writes `.lervo/state/knowledge-resident-request.json`. That is the request file that wakes the resident ([ADR-0606](../0606-close-the-adr-0598-and-0599-follow-ups.md)), so the resident's next cycle reads the release signals again.
- A repository that is not held, including one waiting on `release_unreadable` or any other reason, gets no request.
- The follower adds no timer and no GitHub request; it acts only on the listing it already makes. A paused follower makes no listing, so a host whose follower is paused wakes nothing until it resumes.
- An unreadable registry or publication state wakes nothing, and a failed request is dropped. Neither failure affects the follow cycle.

A published release appears after its tag and its release matrix, so the wake comes later than the tag. A hold that the tag ends before the release is published can still end sooner, at a cycle that runs for another reason.

### Other repositories

The knowledge runtime serves any repository. A repository without a `lervo-release[bot]` preparation commit and without the two release workflows reads `clear` from local Git alone. Its merges behave as before, with no extra GitHub request.

The `release_train` follower hold stays. It answers from the forge's gate, before these signals are read.

## Consequences

- A knowledge publication can no longer move `main` during a CLI release, whichever host owns publication and whatever its follower state.
- A prepared release that is never tagged holds knowledge merges until the next release's tag, or until a person tags the prepared merge commit with its version. Closing a pull request does not end this hold.
- Signal 2 holds for as long as a candidate pull request is open. #683 was open for 10.5 hours (2026-11-28 16:53Z to 2026-11-29 03:28Z). On 2026-11-29 (UTC), candidates #683, #692, #719, #744, and #778 were open for about 6 hours in total.
- People's pull requests keep merging during that time, and each such merge rebuilds the candidate pull request, while knowledge publication waits.
- Once the 2-minute-to-one-hour backoff is spent, `knowledge_publication_waiting` attention appears in ordinary operation, not only after a failure.
- A tag push alone does not start a publication cycle. The follower wakes a held repository once the tag's release is published, as [When a hold ends](#when-a-hold-ends) describes. On a host without a follower, the hold ends at the next cycle that runs for another reason.
- A repository that has the release workflows and uses the `release` label for something else holds knowledge merges while such a pull request is open. A repository without those workflows never reads signals 2 or 3. Publication with `merge: never` is unaffected.

### Limits

- **Merge queue.** A pull request already `queued` stays in the queue when a release starts later, and the queue may merge it during the release. The hold applies only before the publisher enqueues. This repository does not use a merge queue.

## Verification

- `packages/repository-knowledge-runtime/test/knowledge-publication-release-hold.test.ts`: covers each signal against a real bare remote. It also covers a repository without the release workflows, which asks GitHub nothing, look-alike commits, and older tags. It checks that the working tree's workflow files do not count and that the forge is called 0 times without the workflows. Failed Git reads, invalid responses, and unclassified forge failures hold the merge. Rate-limited and credential-refused reads fail the publication with their class, and an unexpected error fails it too. The GitHub label query and the pins to the release tooling are covered too. It also runs a publication that waits on `release_in_flight` with its pull request open and merges once the tag exists.
- `packages/repository-knowledge-runtime/test/knowledge-publication-merge-hold.test.ts`: covers both reasons for the `ready` and `queue` gates without a merge call. It checks that a closed forge gate reads no release signal, and that an unexpected read error fails as `knowledge_publication_merge_failed`. A `rate_limited` or `auth` read stays that failure's `cause` with its class; only `rate_limited` is transient.
- `apps/cli/test/host-follow-release-wake.test.ts`: covers the wake against real checkouts. A repository held on `release_in_flight` receives the resident request. Repositories waiting on `draft` or `release_unreadable`, or without a publication, receive none. The test also checks that the follow cycle wakes only when it sees a newer published release, and that a failing wake leaves the cycle's outcome unchanged. `repository-change-watch.test.ts` already covers the resident waking on the request file.
- `apps/cli/test/knowledge-convergence-attention.test.ts`: covers the instruction for each release reason. It also checks that a merge failure with detail `gh find exit 4 auth` becomes the credential notice, and that `gh find exit 1 rate_limited` becomes the rate-limit retry instruction.
- On 2026-11-30, the read-only signal against this repository's `main` (`c4ac6ce01`, #778 merged, no `v0.75.0` tag yet) read `release_in_flight`.
