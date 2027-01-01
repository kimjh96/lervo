# ADR-1038: Read the repository once in one convergence discovery, and name what it waits for

Status: `accepted`
Decision date: 2026-12-27
Amended by: [ADR-1058](../preparation/1058-lint-a-repository-from-one-scan-and-keep-its-git-histories-between-lints.md) (when the layout check scans for itself)
Amended by: [ADR-1188](1188-follow-only-what-changed-in-the-residents-discovery.md) (the first and the closing scan follow a kept one)
Related: [ADR-0582](../../../distribution/0582-reuse-one-repository-scan-across-an-upgrade-command.md) (reuse of one scan in a command), [ADR-0715](../../repository/source-intake/0715-keep-the-repository-observation-across-resident-cycles.md) (the observation kept between cycles), [ADR-0577](../../../distribution/0577-keep-the-upgrade-exclusion-through-event-loop-stalls.md) and [ADR-0792](../../../distribution/0792-run-the-host-follower-at-interactive-priority.md) (the host's background priority), [ADR-0982](../admission/0982-bound-how-long-one-cycle-holds-the-slot-while-others-wait.md) (how long a cycle may hold the slot), `pli_4e4d8b4e`

## Context

Convergence starts with a discovery: it reads the repository and lists the documents that wait for work. From 2026-12-26T19:29Z to 2026-12-27T06:19Z the installed host ran 19 cycles with a discovery on the `lervo` repository. By its log, discovery took 86.2 minutes of wall time and 14.6 minutes of CPU, and at most 1,010 seconds in one cycle. About 34 of those minutes belonged to no named step.

Two causes were found.

**It waits for a processor.** The host runs as a macOS background service, which the system gives the lowest priority. In one 40-second sample of the installed host at load 48, its threads were ready to run for 75 seconds and ran for 5.4, with about 20 MB read from disk. The same discovery on a clone, in two pairs of runs of the built packages at load 20 to 31:

| Priority   | Wall time        | CPU time       | Main thread busy |
| ---------- | ---------------- | -------------- | ---------------- |
| Normal     | 58.2 s, 25.6 s   | 16.8 s, 14.1 s | 40.6 s, 20.5 s   |
| Background | 221.5 s, 170.5 s | 28.3 s, 24.0 s | 131.0 s, 121.7 s |

**It did the same work several times.** One discovery scanned every file up to three times, inspected normalization three times, extracted all relations of documents' previous versions to use only their headers, and compiled the same path patterns for each path.

The log could not show the first cause. Wall time far above CPU time looks the same for a wait for a processor, for Git, and for a provider.

## Decision

- **One discovery reads the repository once.** The scan it starts with, and the normalization inspection made from it, go to every read-only plan and check inside it. The closing scan that proves nothing moved stays. When Git shows no change since, it is answered from the first scan, as ADR-0582 allows.
- **The layout check reads the generated documents a prepared scan left out.** A directory's capacity counts every document. It scans for itself when one of them moved since the scan, or when complete coverage is required (amended 2026-12-28 by [ADR-1058](../preparation/1058-lint-a-repository-from-one-scan-and-keep-its-git-histories-between-lints.md); until then any generated document made it scan).
- **An apply never takes the prepared scan.** It reads the files as they are when it writes.
- **A previous version of a document gives its header only,** through one implementation.
- **Path patterns are compiled once for each policy and purpose,** not for each path.
- **Every scope in the cost line carries `loopActiveMilliseconds`:** how long the main thread was busy. Far more than CPU time means that it waited for a processor or stood in a blocking call. A line from an older build has no such field, and its reading is unknown.
- **The steps of discovery and of its currency check have names,** so scopes nest up to five deep instead of four.

The host's priority stays as it is.

## Alternatives

- **Raise the host's priority.** The table shows that this would shorten the wait most. It would also take processor time from the owner's own work, which comes first. ADR-0792 raised only the follower, which does little work.
- **Lower the work's CPU by leaving out checks.** The debt a discovery reports would then rest on less evidence.
- **Name the wait from thread samples.** That needs a second process that watches the host. The busy time comes from the process itself at the start and end of a scope.

## Consequences

- The host still waits under load. It waits for less work.
- Busy time covers the whole process, so concurrent scopes share it, as they share CPU time. It does not tell a wait for a processor from a blocking call.
- After one edit, a discovery still reads every file once, and the migration plan, the relation suspects and the layout plan still compute everything again. Their cost grows with the repository. [ADR-1045](1045-keep-what-each-document-came-to-between-convergence-discoveries.md) amends this: it keeps what each document came to between discoveries.

## Verification

- `packages/repository-knowledge/test/knowledge-currency-scan.test.ts`: a currency check with a prepared scan scans once more, for the closing check, also while an instruction bridge is pending. The bridge plan equals the one made without the prepared scan.
- `document-layout-enforcement.test.ts`: the prepared scan gives the same evaluation, also with a generated document it left out.
- `relation-web-suspects.test.ts`, `knowledge-intake-policy.test.ts`, `scan-budget.test.ts`, `process-cost-observation.test.ts`: header extraction, compiled patterns, and busy time.
- On a clone of this repository, one run each before and after, the discovery's digest is the same in all three steps:

| Step           | CPU before | CPU after |
| -------------- | ---------: | --------: |
| First          |     30.1 s |    18.4 s |
| After an edit  |     19.3 s |     8.6 s |
| After a commit |     13.8 s |     9.2 s |

The load was 33 to 40 before and 24 to 35 after, so wall times are not compared here.

## Rollout

After installation, read one day of the host log for `lervo`: wall time, CPU time and busy time for each discovery, against the 19 cycles above. Until then the gain on the installed host is unknown.
