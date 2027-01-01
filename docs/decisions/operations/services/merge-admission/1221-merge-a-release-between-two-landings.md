# ADR-1221: Merge a release between two landings

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-0767](../continuous-integration/0767-tag-a-pinned-release-candidate-before-it-merges-and-never-hold-main.md) (decision 3: how a tagged candidate merges), [ADR-0788](../continuous-integration/0788-tag-the-ade-release-before-it-merges-and-drop-the-merge-command-hooks.md) (decision 1: the last command), [ADR-1047](1047-land-passed-pull-requests-together-through-one-verified-landing.md) (decision 7: a release candidate is asked for too)
Related: [ADR-1187](1187-let-a-push-to-main-take-the-pass-of-the-landing-that-made-it.md), [ADR-1193](1193-let-one-run-on-main-land-what-passed.md), [ADR-1214](1214-land-one-head-without-a-pull-request-of-its-own.md), `pli_733b0877040afb9ed76a4cb2`

## Context

A landing's check counts only for the commit of `main` it was joined on. When `main` moves, the landing closes and its heads start again. The queue itself never moves `main` under an open landing, but a release candidate merged with `gh pr merge`, beside the queue.

On 2027-01-01 the landing #3435 had 19 checks passed and 4 left. The release #3427 merged at 13:09:04Z, and the landing step logged `main_moved #3435` at 13:14:01Z. The same heads started again in #3441, 43 minutes after #3435 had opened. From 2026-12-29 to then, 4 of 22 release merges ended an open landing this way: #3008 (#3014), #3363 (#3417), #3409 (#3418), and #3427 (#3435). The first three landings had been open for 7 minutes or less.

## Decision

1. **A release candidate is asked for like any other head.** After the tag, `node scripts/quality/landing.mjs land --pull-request <number> --head <sha> --review <pli_...>` asks for it. A head is a release when its newest commit is the bot's `chore(cli): prepare release` or `chore(ade): prepare release`, whatever its branch is called, because a feature pull request can carry one too. A head on a `lervo/release-*` branch is one in any case. A release that no release tag names exactly is refused with `landing_release_untagged`, and nothing is written.
2. **The queue merges it when no landing is open,** in the step that ended the last one and before the next one opens. An open landing keeps its check, and the next one is joined on a `main` that holds the release.
3. **It merges without another check, as before.** ADR-0767 lets a tagged candidate merge behind `main`: its tag names a commit that passed every check. It never joins a landing, because the completion check of a tagged release accepts only the tree that Git makes of `main` and the tag. The step reads the tag again right before it merges.
4. **It holds back nobody.** A candidate that GitHub does not let merge yet, because it is held or GitHub still takes in the merge before, is tried once more after 20 seconds and then passed over: the next landing opens, and the candidate is tried when that one ended. `landing_release_waits` tells the requester what it waits for. A candidate that conflicts leaves the queue with `landing_release_conflicts`, and a refusal that will not pass with `landing_merge_refused`.

Code: `scripts/quality/lib/landing-release.mjs`. No other state is added: the request is the commit status of ADR-1047.

## Alternatives

- **Joining the release to the landing with the others.** One check would cover both. The tree then holds more than `main` and the tag, so the completion check could no longer tell a release merge from a later change that hides in it.
- **Landing it alone, with a check.** It costs a whole landing, about 25 minutes of the queue, and verifies what the release already merges without today.
- **Keeping the landing's check when only a release moved `main`.** The landing would reach `main` as a tree that nobody checked.
- **A script of the release that waits for the landing.** It has to guess the seconds between two landings, and every release script would need it.

## Consequences

- A release merges up to one landing later. Tag, publication, and installation come before the merge and do not wait for it. The next preparation does (`release_version_already_tagged`).
- The merge is made with the Actions token, so the landing step starts what follows it (ADR-1192).
- A release does not merge while `main` is marked red. A fix for `main` goes first.
- **A merge by hand still ends an open landing.** Nothing refuses it (ADR-0788). A candidate that conflicts with `main` needs one, and so does a release that is tagged only after its merge (ADR-0564).
- **Rollback.** Revert the change and merge candidates with `gh pr merge` again. A request that still stands on a candidate would then be joined to a landing, so withdraw it first.

## Verification

- `scripts/quality/test/landing-release.test.mjs`: a candidate asked for during a landing leaves its check alone and merges before the next one; the same merge beside the queue ends with `main_moved`; the merge without a landing; a release inside a feature pull request; each way to wait and to leave the queue; the refusal before the tag; and which tags count.
- Read from GitHub on 2027-01-01: the heads of `ade-v0.27.39` and of CLI 0.111.13 count as tagged, and the closed candidate #3431 does not.
- **Not seen yet:** a real release that merges this way. The first one after this lands is read.
