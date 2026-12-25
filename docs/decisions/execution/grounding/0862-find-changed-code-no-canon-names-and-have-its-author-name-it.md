# ADR-0862: Find changed code no canon names and have its author name it

Status: `accepted`  
Date: 2026-12-21  
Amends: [ADR-0552](0552-check-changes-against-the-canon-that-names-them.md) (what Stop records and the next turn shows), [ADR-0669](../providers/hooks/0669-keep-turn-evidence-for-cached-base-and-stop-less-turns.md) (what settling a turn without a Stop records)  
Amended by: [ADR-0913](0913-note-the-checkouts-a-turn-reaches-as-its-calls-run.md) (a checkout the turn only reached is judged too)  
Related: [ADR-0852](../../knowledge/store/0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md) section 8 (a query prefers the canon nearest its target; this decision gets the target named), [ADR-0716](../../knowledge/documents/freshness/0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md) (freshness of documents that name a path), [Find evidence](../../../evidence/quality/knowledge-query-find-2026-12-18.md), pli_354064ecaaa10e997f77dbf3

## Context

ADR-0852 section 8 makes a query prefer the canon nearest its target. That only helps when the canon names the target. The [Find evidence](../../../evidence/quality/knowledge-query-find-2026-12-18.md) counted the code paths edited after a query: a canonical document named 41 of 192. For 73, the nearest named key was a middle directory. For 55, only a top-level directory was named, and for 23 nothing was. Nothing in Lervo found such a path, and nobody was asked to name it, so the share could not rise.

## Decision

### Who finds the path

At Stop, or when a turn that ended without one is settled, the turn governance step ([ADR-0552](0552-check-changes-against-the-canon-that-names-them.md)) finds each changed code path that no canonical document names. A changed path is a code path when it is not Markdown and the knowledge intake policy (`.lervo/knowledge/policy.yaml` and its defaults) does not treat it as generated. A generated path, such as a release intent under `.changes/` or a lockfile, carries no rule of its own, so no canon is asked to name it. It is named when the governing index has an entry for the path itself. A directory above it does not count. The step reads the governing index, the intake policy, and the turn's changed paths. It is deterministic and calls no model.

The governing index is rebuilt only after tracked Markdown changes, so it cannot yet see a name the turn itself wrote. The step therefore also reads each Markdown document the turn changed and judges it by the index's own rule (`documentGoverns` in `packages/repository-knowledge/src/document-governing-index.ts`): the role its path has in the repository layout, whether its current bytes mark it historical, and whether it sits in a `roadmap` directory. It judges every changed document the same way, whether or not the index has read it, so a superseded decision or a new evidence note names nothing. It counts a path as named when that document writes the full repository path in inline code, or links to it with a relative Markdown link. A document over 512 KiB, or one that cannot be read, names nothing at this check; the next index rebuild counts it. The code is `apps/cli/src/turn-governance.ts` and `apps/cli/src/turn-governance-edited-canon.ts`.

### Which paths are the turn's

Only a path the turn itself changed counts, by the rule terminal declarations and the freshness check use: `turnAuthoredFiles` in `apps/cli/src/terminal-turn-authored-files.ts`, read through `turnChangedPaths` in `apps/cli/src/terminal-repository-change.ts`. A path whose bytes match a commit from before the turn, such as one a branch switch or a merge of older work brought in, is not the turn's. The turn's commits, its uncommitted edits, and the conflicts it resolved are.

A merge that waits for its commit, such as one with a conflict, has already put the other branch's files in the checkout, while HEAD still names the commit before it. So the commit in `MERGE_HEAD` counts as HEAD does: what it alone brought in is not the turn's. Until this was read, one turn on 2026-12-23 held 195 changed paths, and 189 of them were main's. The snapshot (`packages/orchestrator/src/repository-snapshot-git.ts`) keeps these commits as `mergeHeads`, so a turn judged later is read with the merge it ended in, not with one the next turn began.

A commit dated after the turn began is the turn's when the checkout's reflog created it, or when nothing shared holds it, as with a subagent's branch the turn merged. Shared means a remote holds it, or the local base branch does while the checkout is on another branch. The base branch was added on 2026-12-25: a team that lands its work on a local `main` without pushing has it on no remote, so one turn in another repository that rebased onto that `main` was recorded with 307 changed code paths, and only 24 of them were in its own commit. On the base branch itself every commit made or merged is on it at once, so there only the remote tells.

A path that one of the turn's own commits wrote stays the turn's after that commit is merged elsewhere and pulled back. HEAD is then a published commit the turn did not make, and it already holds the turn's bytes, so comparing bytes alone gave such a turn no path at all, and no record. The checkout's reflog names the commits the turn made, reverts included. Each one wrote what differs from where HEAD was before it, so amending an older commit gives only the amendment, and a merge gives only what differs from every parent.

Until 2026-12-22 the step took every path that differed between the prompt's snapshot and the Stop's, so moving HEAD counted as changing every file between the two commits, and the next turn was asked to name files it never wrote. In this repository's `turn-governance.json` that day, 16 turns held 8,130 changed code paths, and two of them held 7,945. One of the two switched branches 42 seconds before it ended, and the two commits differ in exactly the 6,045 paths it recorded. The other's record, 5,966 paths, is within 5 of a branch difference but was not matched exactly. The other 14 turns named 28 of 185. The seven-day sum keeps such records until seven days after a release carries this rule, so the installed share is read from turns recorded after that release.

### A turn that ended without a Stop

An interrupted turn, or one whose session was restarted, runs no Stop hook. The settlement worker ([ADR-0669](../providers/hooks/0669-keep-turn-evidence-for-cached-base-and-stop-less-turns.md)) records such a turn, and it now runs the same check (`apps/cli/src/terminal-settled-turn-governance.ts`). Until 2026-12-23 it did not. In this repository's event store, 763 turns changed the repository in the seven days from 2026-12-15T14:19Z. Stop ended 224, and 223 of them have a governance record. The other 539 ended at a next prompt (183) or a session start (356), and none has one, so the named share described 29% of the changing turns.

The worker runs after the turn ended: over 775 turns ended by a next prompt, p50 1.8 s, p95 15.9 s, at most 300 s. The next turn may have written or committed by then, so the turn is judged as it ended. Its bytes come from the snapshot taken at its end and are compared with commits by hash (`apps/cli/src/terminal-commit-file-hashes.ts`). Its HEAD is the one that snapshot recorded, and reflog entries after its end are not its commits. A turn ended by a session start has no such snapshot, so its end is the moment the worker captures it, as for the rest of its record.

A turn whose change was not observed, such as an expired one, stays unrecorded. Before the turn is recorded, its own changed paths are kept in its settlement request as the check it owes. A check that fails leaves the turn's event in place, is retried from those paths, and is reported as `turn_settlement_failed`, so a retry needs neither the snapshots nor an unchanged checkout. A recorded turn whose request owes no check has nothing left to do: a session start leaves the turn open, so the next prompt asks to settle it again.

One limit follows from a session start having no snapshot of its own: when the worker runs only after the next turn has written, that turn's files count as the settled turn's: a file each gives 2 changed paths where 1 is right. A compaction also starts the session again, but inside a running turn, so since 2026-12-23 it settles nothing and the turn's own Stop checks all of it. Before, such a turn was recorded at the compaction and the files it changed afterwards were not checked; that was 386 of the 1,293 turns observed from 2026-12-20 to 2026-12-23T07:40Z.

A turn that began in one checkout and ended in another is judged over both, and over any other its calls reached ([ADR-0913](0913-note-the-checkouts-a-turn-reaches-as-its-calls-run.md)). A checkout whose changes cannot be told leaves its reason in the turn's record.

A late check can arrive after the session's next prompt was prepared. If a newer turn's check already waits, the late one adds only its counts. If the newer turn's check comes second and replaces one that was never shown, the paths that check asked to name are asked again, after the new turn's own, unless canon names them by then. They are not counted again.

### Who writes the name, and how

The agent that changed the path writes the name. Lervo never writes it, because only that agent knows which rule the file carries out, and a name Lervo wrote would put Lervo-managed bytes inside a user-owned document. The same session's next turn shows the line that ADR-0552 already shows, with one more sentence:

> No canonical document names `<paths>`, which an earlier turn of this session changed. Name each as its full repository path in inline code or a link, in the canonical document whose rule it carries out, such as `<documents>`; a file no rule is about needs no name.

The line names up to three paths and three documents. It suggests the documents that name the path's nearest directory below the top level. When only a top-level directory such as `apps/` is named, or nothing is, it suggests the canonical documents the turn selected. A top-level convention covers every file under it, so naming the file there would not tell a query which rule the file carries out. The line is a check, not a block. A file no rule is about, such as a test helper, needs no name, and the agent decides that.

### Health reports the named share

Each turn record gains `codePathCount` and `namedPathCount`. The Find value sums them over seven days, and the Find gap line adds "N/M changed code paths named by canon". Both stay absent until a turn records them, never zero.

## State, events, privacy, and failure meaning

- `.lervo/state/turn-governance.json` is at `schemaVersion: 3`. Turns gain optional `codePathCount` and `namedPathCount`. Pending checks gain optional `unnamed` and `nameIn` (at most three each). Earlier readers ignore the new fields. A pending check names its session by the provider session digest, the only form a settlement request keeps; a check kept under the earlier key is never shown and leaves after seven days.
- The fields hold repository paths and counts, never content. No event is added.
- The edited-document read happens only with the check and reads only documents the turn changed, as they are in the checkout. For a settled turn, that can include what the next turn has since written in them. A failure there, including a layout that cannot be read, loses that turn's in-turn names, never the record, and never blocks Stop.
- An intake policy that cannot be read leaves the turn's `codePathCount` and `namedPathCount` absent, so the counts read as unknown, never as every path counted.

## Consequences

- When Git history cannot be read, the shared rule keeps every changed path, so such a turn can still count a branch switch. A file restored on purpose to the bytes of an earlier commit, and not committed, does not count.
- `git merge --squash` leaves no `MERGE_HEAD`, and Lervo does not read one in a reftable repository or under Git overrides such as `GIT_DIR`. Until its commit, such a merge still counts whole, as does one in an end snapshot saved before `mergeHeads`.
- A rebase writes older commits again, so its entries alone make no path the turn's. A conflict resolved while rebasing is lost once the rebased commit was merged and pulled back in the same turn.
- Work made elsewhere during the turn, landed on the local base branch, and then taken into a checkout that is on another branch is not the turn's, even when the turn's own subagent made it. A remote has counted the same way since pli_a833ba95. A turn judged later is read with the branch the checkout is on then.
- A path the turn committed on a branch it then left counts when the checkout's own bytes of that path also changed. The turn did write it, so this is the safe side.
- The rule runs Git at each Stop that changed the repository. On this repository, 20 runs each at a load average near 20 took p50 216 ms and p95 303 ms with HEAD unmoved, and p50 274 ms and p95 360 ms with 264 paths between the two commits. The whole Stop was not timed. Reading the turn's own commits adds one Git command. Over 16 created commits, 20 alternating runs at a load average near 25 took p50 243 ms and p95 359 ms without it, and p50 298 ms and p95 338 ms with it.
- Git filters such as line-ending conversion make a checked-out file differ from its commit. A settled turn compares hashes of the raw bytes, so it counts such a file when a branch switch changed it.
- A settled turn's comparison runs in the detached worker, not in a hook. For 2,629 paths of this repository against one commit, 8 runs at a load average near 21 took a median of 109 to 134 ms and at most 166 ms.
- A path changed in two turns counts twice, so the share is compared with a baseline only as a share, not as counts.
- Naming more code paths makes more documents suspect under [ADR-0716](../../knowledge/documents/freshness/0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md) when that code changes. This is intended: the document that names the file is the one to keep current.
- The Find evidence does not write how it chose its 192 code paths, so whether its 41 of 192 compares with this share is unknown. Under this decision's definition, Bora's probe on #1953 (pli_a512616f166d0230c6958fcb) counted 316 changed paths that are not Markdown over the last 80 non-merge main commits before it, against the index of that day. Without the 46 release intents, none of them named, 67 of 270 are named. Whether other generated paths, such as lockfiles, are among the 270 is not recorded.
- The named share is the outcome measure. This decision is delivered when the installed CLI shows it above 67 of 270.

## Rejected alternatives

- **Lervo writes the name.** It would have to choose a document and a place for a rule it does not know, and it would write into user-owned canon.
- **Block Stop until the path is named.** A block costs another provider turn on every unnamed change, and many changed files carry no rule.
- **Count a directory name as naming the path.** That is the state the evidence measured; a query cannot tell which of many documents under `apps/cli/` governs one file.

## Verification

- `apps/cli/test/turn-governance.test.ts` covers paths named and unnamed by the index, the suggested documents for a middle and a top-level directory, the line, names written in the turn by an edited canonical document and a new document, a roadmap, a superseded decision old or new, and an evidence note that name nothing, a release intent no one is asked to name, an unreadable intake policy that leaves the counts absent, a Stop without the checkout, the per-turn counts and their seven-day sum, and relative link resolution.
- `apps/cli/test/terminal-turn-authored-files.test.ts` covers work landed on the local base branch that a turn on another branch rebased onto or merged, a subagent's branch not yet on the base, and a base branch with no local copy.
- `apps/cli/test/terminal-repository-change.test.ts` covers a branch switch that adds no path, a turn's commit and uncommitted file beside a merge of older work, a merge conflict the turn resolved, the turn's commit and its resolved conflict after main brought them back by a merge commit or a squash, a published revert, a merge that waits for its commit, alone and after the next turn commits, abandons, or begins it, an amended older commit, and an older branch the turn only rebased.
- `apps/cli/test/terminal-turn-settlement.test.ts` covers turns ended by a next prompt and by a session start, a later file and a later commit that are not the turn's, the line the session then sees, a settled turn asked for again, and a check that fails once and is retried after its snapshots are gone. `apps/cli/test/terminal-repository-change.test.ts` also covers an ended turn judged after the next turn edited, committed, and reset. `apps/cli/test/turn-governance.test.ts` also covers a late check beside a newer one and paths asked again until canon names them.
- `apps/cli/test/terminal-turn-knowledge-use.test.ts` covers a whole Stop in the main checkout after a branch switch: only the turn's own edit is reported.
- `apps/cli/test/repository-health-projection.test.ts` covers the named share in the Find value and line, and its absence when no turn counted it.
