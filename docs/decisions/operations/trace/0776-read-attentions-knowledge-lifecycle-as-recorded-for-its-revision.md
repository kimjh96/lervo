# ADR-0776: Read attention's knowledge lifecycle as recorded for its revision

Status: `accepted`
Decision date: 2026-12-08
Amended by: [ADR-0923](0923-show-the-last-recorded-knowledge-lifecycle-and-record-it-in-the-background.md) (without an entry for its revision, attention shows the last recorded one and the resident records it again), [ADR-1165](1165-name-the-moment-a-recorded-knowledge-lifecycle-describes.md) (the entry must also name the same HEAD and the same files outside the revision)
Amended by: [ADR-1177](../../knowledge/maintenance/preparation/following/1177-ask-for-execution-evidence-only-when-a-citation-needs-it.md) (the first inspection reads the event log only when a citation asks)
Amends: [ADR-0356](0356-reuse-exact-terminal-knowledge-lifecycle-inspections.md) (who may reuse an entry without an exact source match)
Related: [ADR-0361](../../execution/applications/0361-project-operating-attention-without-new-authority.md), [ADR-0554](../../execution/verification/0554-bound-what-a-reader-retains-never-history-length.md), `pli_1f913751`, `pli_c3d43d7c`, `pli_cbab9134`

## Context

Every hook's health line tells agents to run `lervo application attention --json`. On 2026-12-08, the command took 68 s on this Mac with 951 MB of memory in `~/Lervo/lervo`. On 2026-12-06 it used 21 s of CPU. Its cost grew with the event log.

A CPU profile of one run (v0.95.0, 27.5 s sampled) names the cause. `collectLocalKnowledgeSources` took 16.9 s. It walks the whole event log through `visitEventSnapshot`, and every row is hash-checked and schema-validated again (`rowToEvent`, 14.5 s). The store holds 237,458 events (446 MB). The walk collects the execution-event sources, and their digest (another 1 s) is one coordinate of the knowledge lifecycle cache (ADR-0356).

That coordinate changes with every hook, because each prompt appends execution events such as `context.selected`. So attention paid the full walk on every call and usually missed the cache as well, which added a complete scan and lint. The health projection already avoids the walk: it reads the entry the last complete inspection wrote for the revision, whatever sources that one read (`as_recorded`, `pli_cbab9134`). Attention did not.

## Decision

`lervo application attention` reads the knowledge lifecycle as recorded:

1. It first checks for a materialization transaction, as ADR-0356 requires before any reuse.
2. It then takes the entry recorded for the checkout's exact repository revision, knowledge projection, and CLI version, whatever execution events that inspection read. It reports `coverage.knowledgeLifecycle: "cached"`.
3. Only when no such entry exists does it inspect completely: it collects the sources, scans, lints, and records the entry. It reports `"complete"`.

The rest of the lifecycle inspection (workstream, terminal integration, activation, and replica service) still runs on every call.

What does not change:

- A turn's `Stop`, the turn settlement worker, and `lervo terminal` inspection keep the exact match of ADR-0356, sources included. Only attention reads as recorded.
- The cache file, its coordinates, and its contents are unchanged. No event or state is added.

Why this is safe: repository files, policy, the knowledge projection, and the CLI still invalidate the entry exactly. Execution events only add evidence. An issue that depends only on events appended since the last complete inspection appears at the next one, which runs on the next revision or the next gate that matches exactly.

### Failure meaning

- An unreadable or mismatched entry counts as none, and attention inspects completely, as before.
- A materialization transaction in progress fails the lifecycle read, and attention reports the lifecycle `unavailable`, as before.
- `"cached"` tells the reader that the lifecycle was not inspected in this call.

## Consequences

- Within a revision, only the first attention call pays the walk and the lint. Later calls read one small file.
- A call after a commit or file change still pays the full cost once. That cost still grows with the event log. Bounding the walk itself, for example by keeping a verified prefix, is a separate decision for the gates that need the exact match.
- `"cached"` coverage, which the health projection already reported, now also appears in attention output.

## Verification

- `apps/cli/test/operating-attention-lifecycle-evidence.test.ts`: the first attention call collects the sources once and reports `complete`. The second call collects nothing and reports `cached`. After a file changes, the next call collects again and reports `complete`. Without the as-recorded read, the second call collects again and the test fails.
- `apps/cli/test/terminal-linked-worktree.test.ts` and `apps/cli/test/terminal-knowledge-lifecycle-cache.test.ts` still pass, so the exact-match gates are unchanged.
- On this Mac, `lervo application attention --json` in `~/Lervo/lervo` is timed before and after the change.
