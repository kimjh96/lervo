# ADR-0795: Keep only pushes that reached the remote, and call each landing once

Status: `accepted`
Decision date: 2026-12-09
Amends: [ADR-0789](0789-land-a-record-by-the-heads-its-agent-pushed.md) (sections 1, 2, and 3, and its limits)
Related: [knowledge delivery](../../../specifications/knowledge/knowledge-store/delivery.md#lervo-git-hooks), [what a record waits for](../../../specifications/knowledge/work-records/observed-waits.md#landing), `pli_1b7ccfcc`

## Context

ADR-0789 lands a record by the branch heads its agent pushed. Orin's review of its code, after it merged, found five gaps, each shown by a counterexample on the merged tree:

1. **Two claims within one second read in the wrong order.** A turn's end orders heads by the UTC second the hook wrote. Two claims that earlier ends left within one second fall back to their file names, and `pushed.10.…` sorts before `pushed.9.…`, so the older push reads as the newest.
2. **A push that sent nothing is kept.** The `pre-push` hook runs before Git sends anything. `git push --dry-run`, a push the remote refuses, and a push that fails on the way all write a line, and the record keeps a head no remote has.
3. **A head the default branch already holds is kept.** A branch pushed at a commit already on `main` names no work of its own, yet the next landing look finds it there at once and calls the agent.
4. **A landing calls again.** A landing clears the record's heads, but the same commit can come back: a claim whose release did not run is read again, and the same commit pushed to another ref is a new head. Either way the next look calls the agent a second time for the same landing.
5. **Section 1 says the `pre-commit` hook is unchanged apart from its version line.** It is not. From v3 on, the hook runs the repository's own hook as a child and exits with its status, where v2 replaced itself with that hook through `exec`.

## Decision

### 1. A line is a candidate; Git's record of the remote decides

The `pre-push` hook (v4) writes `<commit> <remote ref> <UTC time> <remote>`, and only for a push to a remote the checkout names (`git config --get remote.<name>.url` succeeds). A push to a URL writes nothing.

A turn's end keeps a line's head only when the remote-tracking ref of the pushed branch, `refs/remotes/<remote>/<branch>`, or `refs/remotes/origin/main` holds the commit (`git for-each-ref --contains`). Git updates a remote-tracking ref only after the remote accepted the push, so a dry run, a refused push, and a push that failed on the way are dropped. The default branch counts too, for a branch deleted after its merge. This also closes ADR-0789's "refused push" limit.

- A commit the checkout no longer has is dropped.
- When Git cannot answer, because a read took longer than 5 seconds or failed for a commit the checkout has, the end keeps nothing and releases nothing, so the next end checks the same lines again. Nothing passes unchecked.
- A v3 line has no remote; it is read as pushed to `origin`.

### 2. The hook skips a head the default branch already holds

Before writing a line, the hook runs `git merge-base --is-ancestor <commit> refs/remotes/origin/main` and writes nothing when it succeeds. The check is made at push time, against `origin/main` as last fetched; the hook does not fetch. Filtering at the turn's end instead would drop a head a turn pushed and then merged before it ended, and that head is the landing the record waits for.

### 3. Claims read in the order they were claimed

A claim is now named `<name>.<place>.<pid>.<16 hex>`. The place is the claim time in milliseconds, zero-padded to 13 digits, or one more than the largest place a stopped reader left when that is later. A turn's end reads the claimed files in order of place, and each file in the order the hook appended to it. Every line in a file was appended before every line of a file claimed after it, so this is the order of the pushes. The time in a line is checked for its format and plays no part in the order.

A claim from before this decision, `<name>.<pid>.<16 hex>`, reads before every placed claim, ordered by its modification time, which is when the hook last appended to it. The failed-open marker reads its claims the same way.

### 4. A record never keeps a commit a landing cleared

**Cleared commits.** When a landing clears a record's heads, the record remembers the commit of each head it cleared, including the one the landing named, each once and newest last. Across its landings it remembers at most 32, four times the 8 heads it keeps at once. `pushedHeadEvents` drops every head whose commit it remembers, under any ref. A claim read again and the same commit pushed elsewhere both add nothing, so a landing calls once. A new commit after it is kept and lands as before.

This covers the earlier heads of the same pull request: a turn that pushed `a` and then `b` keeps both, the landing names `b`, and a claim read again names both. Remembering only the named commit, as this section first decided, kept `a` again, and the next look called the same landing a second time.

**Dropped commits.** The bound of 8 heads drops the oldest of more, and a dropped head is still a push of the same pull request. Clearing only the heads still kept left it out: a turn that pushed ten heads kept the newest eight, the landing cleared those, and the claim read again kept the first two, so the next look called again (Orin, #1567). So the record also remembers the commit of each head the bound dropped since its last landing, at most 32, and a landing clears those with the kept heads. A dropped head pushed again is kept as the newest and is no longer counted as dropped.

**Claims of more than 8 heads.** `pushedHeadEvents` reads only the newest 8 heads of one claim, the ones the record would keep, before it drops the cleared ones. A larger claim therefore reads the same eight each time and never reaches past them to heads it never kept.

### 5. ADR-0789 section 1 is corrected

ADR-0789 now says that from v3 on both hooks run the repository's own hook as a child and exit with its status, where v2 replaced itself with that hook through `exec`. The `pre-push` hook needs the child so that it can write its lines after the repository hook let the push run. The `pre-commit` hook shares the same function, so its behaviour for the repository hook changed with it: the outcome is the same status, but the hook is no longer replaced.

## Rejected alternatives

- **Tell a dry run from the parent process's arguments.** The hook would read `git`'s command line through `ps`, which differs across platforms, and a refused or failed push would still be kept.
- **A `reference-transaction` hook on the remote-tracking ref.** A fetch moves the same refs, and the hook cannot tell a fetch from a push.
- **Filter heads on the default branch at the turn's end.** It drops a push that merged within the same turn, which is the landing the record waits for.
- **Order by a finer time in each line.** Two ends' claims still interleave with appends, and a clock that steps back reorders them. The claim order is what the rename already fixes.

## Consequences

- A record lands only by work that reached its remote and was not on the default branch when it was pushed.
- A landing calls its agent once, however often the same commit is read or pushed again.
- A turn's end runs up to two Git reads per distinct line it claimed.

## Limits

- **A push to a URL** names no remote the checkout records, so it keeps no head.
- **A remote without the default fetch refspec** has no remote-tracking ref for the branch; a head kept by it alone is dropped unless `origin/main` holds it.
- **A deleted tracking ref.** A branch whose remote-tracking ref was pruned before the turn's end keeps its head only if `origin/main` holds it.
- **A stale `origin/main`.** The hook does not fetch, so a head merged since the last fetch is still written, and its landing calls once.
- **A head cleared without landing.** A landing clears every kept head, also one pushed to another branch that the default branch does not hold. That head is remembered with the rest, so pushing it again later does not call when it lands; a new commit on that branch does.
- **More than 32 cleared or dropped commits.** The oldest are forgotten. A claim left unreleased through more landings than that could keep one of them again, and so could a claim that names a head dropped before 32 newer ones were dropped.

## Verification

`apps/cli/test/knowledge-git-hooks.test.ts`, through real pushes to a bare `origin`:

- A dry run and a push the remote's `pre-receive` refuses leave a line that the turn's end does not keep; a real push afterwards is kept.
- A push to a URL writes nothing.
- A branch pushed at a head `origin/main` holds writes nothing, and its next commit is kept.
- A push under `TZ=Asia/Seoul` writes a UTC time within two minutes of now.
- Neither a held push nor a push that runs leaves `lervo-push.*` or `lervo-gate.*` in `TMPDIR`.

`apps/cli/test/work-pushed-marker.test.ts`:

- Each line's remote is what Git is asked about, and a v3 line's is `origin`.
- A line Git says did not reach its remote is dropped and released; a line Git cannot answer for keeps and releases nothing.
- Claims read by place, whatever time a line names; two claims from before places, written within one second, read by modification time; a new claim reads after a left claim whose place is still to come.
- A marker of exactly 64 KiB is read and one byte more is not; a marker that is a link is not read.
- Against a real repository, `gitPushReached` says yes for a head only `origin/main` holds, as for a branch deleted after its merge, and no before; no for a commit the checkout does not have; and cannot say when Git cannot start.

`packages/repository-knowledge/test/work-record-pushed.test.ts`:

- One commit pushed under two refs is kept under each.
- After a landing, the same commit under its ref or another adds nothing and the next look calls nobody, and a new head is kept.
- A claim of two heads read again after their landing keeps neither, so the look calls nobody.
- A claim of ten heads keeps the newest 8, adds nothing read again before the landing, and keeps none read again after it.
- Two turns of six and four heads remember the two dropped, the landing clears all ten, and the first turn's claim read again keeps nothing.
- A dropped head pushed again is kept and no longer dropped, and one dropped twice is remembered once.
- 41 pushes remember the newest 32 dropped, and the landing the newest 32 of all it cleared.
- Across landings of 36 commits the record remembers the newest 32, each once, and keeps the oldest again.

## Rollout

1. This ADR and its code ship in one pull request, reviewed by Orin, as a `patch` CLI change.
2. `lervo upgrade --apply` replaces the v3 hooks with v4 in each checkout. Until then a v3 hook writes lines without a remote, which are read as pushed to `origin` and checked the same way.
