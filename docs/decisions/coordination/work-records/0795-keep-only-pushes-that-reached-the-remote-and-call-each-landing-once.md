# ADR-0795: Keep only pushes that reached the remote, and call each landing once

Status: `accepted`
Decision date: 2026-12-09
Amends: [ADR-0789](0789-land-a-record-by-the-heads-its-agent-pushed.md) (sections 1, 2, and 3, and its limits)
Related: [knowledge delivery](../../../specifications/knowledge/knowledge-store/delivery.md#lervo-git-hooks), [what a record waits for](../../../specifications/knowledge/work-records/observed-waits.md#landing), `pli_1b7ccfcc`

## Context

ADR-0789 lands a record by the branch heads its agent pushed. Orin's review of its code, after it merged, found five gaps, each shown by a counterexample on the merged tree:

1. **Two claims within one second read in the wrong order.** A turn's end orders heads by the UTC second the hook wrote. Two claims that earlier ends left within one second then fall back to their file names, and `pushed.10.…` sorts before `pushed.9.…`, so the older push reads as the newest.
2. **A push that sent nothing is kept.** The `pre-push` hook runs before Git sends anything. `git push --dry-run`, a push the remote refuses, and a push that fails on the way all write a line, and the record keeps a head no remote has.
3. **A head the default branch already holds is kept.** A branch pushed at a commit that is already on `main` names no work of its own, yet the next landing look finds it there at once and calls the agent.
4. **A landing calls again.** A landing clears the record's heads, but nothing stops the same commit coming back: a claim whose release did not run is read again, and the same commit pushed to another ref is a new head. Either way the next look calls the agent a second time for the same landing.
5. **Section 1 says the `pre-commit` hook is unchanged apart from its version line.** It is not. From v3 on, the hook runs the repository's own hook as a child and exits with its status, where v2 replaced itself with that hook through `exec`.

## Decision

### 1. A line is a candidate; Git's record of the remote decides

The `pre-push` hook (v5) writes `<commit> <remote ref> <UTC time> <remote> <pusher>` and writes only for a push to a remote the checkout names (`git config --get remote.<name>.url` succeeds). A push to a URL writes nothing.

A turn's end keeps a line's head only when the remote-tracking ref of the pushed branch, `refs/remotes/<remote>/<branch>`, or `refs/remotes/origin/main` holds the commit (`git for-each-ref --contains`). Git updates a remote-tracking ref only after the remote accepted the push, so a dry run, a refused push, and a push that failed on the way are dropped. The default branch counts too, for a branch deleted after its merge. This also closes ADR-0789's "refused push" limit.

A commit the checkout no longer has is dropped. When Git cannot answer, because a read took longer than 5 seconds or failed for a commit the checkout has, the end keeps nothing and releases nothing, so the next end checks the same lines again. Nothing passes unchecked.

A v3 line has no remote; it is read as pushed to `origin`. A v4 line has no pusher; it is read as a push that has ended (section 6).

### 2. The hook skips a head the default branch already holds

Before writing a line, the hook runs `git merge-base --is-ancestor <commit> refs/remotes/origin/main` and writes nothing when it succeeds. The check is made at push time, against `origin/main` as last fetched; the hook does not fetch. Filtering at the turn's end instead would drop a head a turn pushed and then merged before it ended, and that head is the landing the record waits for.

### 3. Claims read in the order they were claimed

A claim is now named `<name>.<place>.<pid>.<16 hex>`, where the place is the claim time in milliseconds, zero-padded to 13 digits, or one more than the largest place a stopped reader left when that is later. A turn's end reads the claimed files in order of place, and each file in the order the hook appended to it. Every line in a file was appended before every line of a file claimed after it, so this is the order of the pushes. The time in a line is checked for its format and plays no part in the order.

A claim from before this decision, `<name>.<pid>.<16 hex>`, reads before every placed claim, ordered by its modification time, which is when the hook last appended to it. The failed-open marker reads its claims the same way.

### 4. A record never keeps a commit a landing cleared

When a landing clears a record's heads, the record remembers the commit of each head it cleared, the one the landing named among them, each once and newest last. Across its landings it remembers at most 32, four times the 8 heads it keeps at once. `pushedHeadEvents` drops every head whose commit it remembers, under any ref. A claim read again and the same commit pushed elsewhere both add nothing, so a landing calls once. This covers the earlier heads of the same pull request too: a turn that pushed `a` and then `b` keeps both, the landing names `b`, and a claim read again names `a` as well as `b`. Remembering only the named commit, as this section first decided, kept `a` again, and the next look called the same landing a second time. A new commit after it is kept and lands as before.

The bound of 8 heads drops the oldest of more, and a dropped head is still a push of the same pull request. Clearing only the heads still kept left it out: a turn that pushed ten heads kept the newest eight, the landing cleared those, and the claim read again kept the first two, so the next look called again (Orin, #1567). So the record also remembers the commit of each head the bound dropped since its last landing, at most 32, and a landing clears those with the kept heads. A dropped head pushed again is kept as the newest and is no longer counted as dropped. `pushedHeadEvents` reads only the newest 8 heads of one claim, the ones the record would keep, before it drops the cleared ones. A claim of more heads therefore reads the same eight each time and never reaches past them to heads it never kept.

### 5. ADR-0789 section 1 is corrected

ADR-0789 now says that from v3 on both hooks run the repository's own hook as a child and exit with its status, where v2 replaced itself with that hook through `exec`. The `pre-push` hook needs the child so that it can write its lines after the repository hook let the push run. The `pre-commit` hook shares the same function, so its behaviour for the repository hook changed with it: the outcome is the same status, but the hook is no longer replaced.

### 6. A push still on its way stays a candidate

The hook writes its line before Git sends anything, and Git updates the remote-tracking ref only once the remote accepted the push. A turn that ends while its push is still sending, behind a slow network or a remote's long `pre-receive`, therefore found no tracking ref holding the commit and dropped the line for good, so the record never landed by that push (Orin's follow-up on #1567, `pli_5ae45fae`).

The hook now ends each line with its pusher, the process ID of the `git push` that ran it (`$PPID`). Before it asks Git, a turn's end checks whether that process still runs (`kill(pid, 0)`; a process it may not signal still runs). It asks first, so a push that finished between the two reads is never mistaken for one still sending. A line whose pusher still runs and that Git says has not reached its remote is kept as it was written: the release writes it to a new claim file before it removes the claimed ones. That file is placed at the newest place among the claims it replaces, so the next end reads it before every line appended after this end, and the order of pushes holds. A line whose push has ended and did not reach its remote is dropped as before.

### 7. A line Git never answers is shown

When Git cannot answer, the end keeps and releases nothing (section 1), and the next end asks again. That repeated silently for as long as Git could not answer, which is a check Lervo did not finish passing as quiet (`rule_71ba2fb394f82b0827829cd2`). The end now notes the checkout, by the sha256 of its path, in a private record of the repository's Lervo state (`.lervo/state/knowledge/pushed-heads-unanswered.json`): when it was first unanswered, when last, and how many distinct heads it could not check. The first end that gets Git's answer there removes the entry. At most 32 checkouts are kept, the latest first.

While any entry is left, the attention report shows `pushed_heads_unanswered`, observed and not blocking, with the number of checkouts and heads and the first time. It is for the agent's turn ends to clear, and no one has to act: the next end that Git answers clears it. It is shown from the first unanswered end, with no waiting time, because nothing is kept while Git does not answer.

## Rejected alternatives

- **Tell a dry run from the parent process's arguments.** The hook would read `git`'s command line through `ps`, which differs across platforms, and a refused or failed push would still be kept.
- **A `reference-transaction` hook on the remote-tracking ref.** A fetch moves the same refs, and the hook cannot tell a fetch from a push.
- **Filter heads on the default branch at the turn's end.** It drops a push that merged within the same turn, which is the landing the record waits for.
- **Order by a finer time in each line.** Two ends' claims still interleave with appends, and a clock that steps back reorders them. The claim order is what the rename already fixes.
- **Keep every unreached line for a fixed time.** A refused push would then be kept until the time passed, and any length is a guess at how slow a push may be. The pusher says whether the push is still sending.
- **Have a `post-push` step write the line.** Git has no hook after a push is sent, and a wrapper around `git push` misses a push run without it.
- **Show unanswered lines only after a waiting time.** Any length is a guess, and nothing is kept meanwhile, so the report shows the first unanswered end.

## Consequences

- A record lands only by work that reached its remote and was not on the default branch when it was pushed.
- A landing calls its agent once, however often the same commit is read or pushed again.
- A turn's end runs up to two Git reads per distinct line it claimed, and one process check per line.
- A push still sending when a turn ends lands its record at a later end.
- A checkout whose pushed heads Git cannot answer for is visible in the attention report until an end gets the answer.

## Limits

- **A push to a URL** names no remote the checkout records, so it keeps no head.
- **A remote without the default fetch refspec** has no remote-tracking ref for the branch; a head kept by it alone is dropped unless `origin/main` holds it.
- **A deleted tracking ref.** A branch whose remote-tracking ref was pruned before the turn's end keeps its head only if `origin/main` holds it.
- **A stale `origin/main`.** The hook does not fetch, so a head merged since the last fetch is still written, and its landing calls once.
- **A head cleared without landing.** A landing clears every kept head, also one pushed to another branch that the default branch does not hold. That head is remembered with the rest, so pushing it again later does not call when it lands; a new commit on that branch does.
- **More than 32 cleared or dropped commits.** The oldest are forgotten. A claim left unreleased through more landings than that could keep one of them again, and so could a claim that names a head dropped before 32 newer ones were dropped.
- **A reused process ID.** When the system gives a finished push's process ID to another process before the end checks it, the end takes the push as still sending and keeps its line one more end. A refused push's line can so outlive its push by a turn; it is never kept as a head, because Git still decides.
- **A push that keeps sending.** Its line is carried from end to end while `git push` runs; nothing is lost and nothing is kept until Git answers.
- **A line Git never answers.** The checkout stays in the attention report, and every end there asks Git again. Lervo does not drop the lines after any time, because they may name the push a record waits for; the report is how an agent learns the checkout's Git cannot answer.
- **More than 32 unanswered checkouts.** The record keeps the latest 32; an older one is shown again at its next unanswered end.

## Verification

- `apps/cli/test/knowledge-git-hooks.test.ts`: through real pushes to a bare `origin`, a dry run and a push the remote's `pre-receive` refuses leave a line that the turn's end does not keep, and a real push afterwards is kept; a push to a URL writes nothing; a branch pushed at a head `origin/main` holds writes nothing, and its next commit is kept; a push under `TZ=Asia/Seoul` writes a UTC time within two minutes of now; neither a held push nor a push that runs leaves `lervo-push.*` or `lervo-gate.*` in `TMPDIR`; a push the remote's `pre-receive` holds writes the running `git push` as the pusher, the turn's end keeps nothing and leaves the line claimed, and the end after the push finishes keeps its head.
- `apps/cli/test/pushed-heads-unanswered.test.ts`: an unanswered end shows `pushed_heads_unanswered` from the first time with the heads it could not check, and the end that gets Git's answer removes it; checkouts are counted apart; the record holds no path and is not written when nothing is unanswered.
- `apps/cli/test/work-pushed-marker.test.ts`: each line's remote is what Git is asked about, and a v3 line's is `origin`; a line Git says did not reach its remote is dropped and released; a line Git cannot answer for keeps and releases nothing; claims read by place, whatever time a line names; two claims from before places, written within one second, read by modification time; a new claim reads after a left claim whose place is still to come; a marker of exactly 64 KiB is read and one byte more is not; a marker that is a link is not read; an unanswered claim names each head it could not check once; a line whose pusher still runs and did not reach its remote is kept for the next end and read before a line appended after, while one whose pusher ended is dropped; the pusher is asked about before Git; a pusher is read only after a remote, and `0` or eleven digits are refused; a turn's end keeps a push still on its way with the record at the next end. Against a real repository, `gitPushReached` says yes for a head only `origin/main` holds, as for a branch deleted after its merge, and no before; no for a commit the checkout does not have; and cannot say when Git cannot start.
- `packages/repository-knowledge/test/work-record-pushed.test.ts`: one commit pushed under two refs is kept under each; after a landing, the same commit under its ref or another adds nothing and the next look calls nobody, and a new head is kept; a claim of two heads read again after their landing keeps neither, so the look calls nobody; a claim of ten heads keeps the newest 8, adds nothing read again before the landing, and keeps none read again after it; two turns of six and four heads remember the two dropped, the landing clears all ten, and the first turn's claim read again keeps nothing; a dropped head pushed again is kept and no longer dropped, and one dropped twice is remembered once; 41 pushes remember the newest 32 dropped, and the landing the newest 32 of all it cleared; across landings of 36 commits the record remembers the newest 32, each once, and keeps the oldest again.

## Rollout

1. This ADR and its code in one pull request, reviewed by Orin. It ships as a `patch` CLI change.
2. `lervo upgrade --apply` replaces the v3 hooks with v4 in each checkout. Until then a v3 hook writes lines without a remote, which are read as pushed to `origin` and checked the same way.
3. Sections 6 and 7 follow in a second pull request, also reviewed by Orin, as a `patch` CLI change, and the ADR is accepted with it. `lervo upgrade --apply` replaces v4 hooks with v5; until then a v4 line reads as a push that has ended, which is the behaviour before section 6.
