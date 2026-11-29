# ADR-0683: Park an owner rule the document layout refuses

Status: `accepted`
Decision date: 2026-11-30
Amends: [ADR-0594](../../maintenance/0594-keep-knowledge-publication-moving-and-apply-owner-rules-on-every-host.md) (when a recorded apply failure is retried)
Related: [ADR-0545](0545-apply-owner-stated-rules-without-a-review-command.md), [ADR-0595](../../maintenance/0595-back-off-held-and-failing-residents-and-refresh-health-only-on-change.md) (the hourly bound for an unchanged fingerprint), [issue #762](https://github.com/kimjh96/lervo/issues/762)

## Context

On 2026-11-29 the Mac knowledge host held one CPU core busy for more than four hours while health reported the resident as `knowledge_capacity_unavailable`. A live CPU profile and the host's own cycle log showed that the resident was not polling. It ran a full cycle in `axli` about every 100 seconds, and each cycle spent about 30 seconds of CPU. The `owner_rules` scope took 20.9 seconds of it.

`axli` had 11 stored owner-rule candidates. Every one failed with `document_directory_file_capacity_exceeded`, because `docs/instructions/generated/` already held 32 documents, the layout's `maxDirectDocuments`. They had failed 41 to 206 times each. ADR-0594 records the failure but retries every candidate on every cycle. Each attempt re-reads the whole event store twice and rescans the repository before the layout refuses the write. In `axli`, that means a 40 MB store read 22 times per cycle.

The background share of [ADR-0675](../../maintenance/0675-give-background-knowledge-a-bounded-share-while-turns-run.md) does not change this. Applying a rule makes no provider call.

## Decision

A candidate refused by a layout-capacity blocker is parked. The blockers are `document_directory_file_capacity_exceeded`, `document_directory_child_capacity_exceeded`, and `document_repository_capacity_exceeded`.

- **What is recorded.** The failure record in `.lervo/state/knowledge/instruction-apply-failures.json` adds an optional `layoutCapacityKey`. The key digests three inputs:
  - the capacity hash of the current layout, the same identity that parks convergence batches (`canonicalDocumentLayout`); it covers the layout policy, routes, roles, and observed document counts, and document edits do not change it;
  - the provider surface roles, which the layout evaluator applies but the capacity hash leaves out;
  - a parking key version in code, raised whenever the evaluator or the place generated rules are written changes, so an upgrade retries every parked candidate once.
- **When it is skipped.** A later apply pass skips the candidate while two things hold: the current key equals the recorded one, and less than one hour has passed since `lastFailedAt`. A skipped candidate counts as `deferred`. Its record is kept unchanged, so attention still shows the code, first failure, and attempt count.
- **When it is retried.** It is retried when the key changes, for example when a document is removed or the layout policy raises a limit. It is also retried after an hour, the bound ADR-0595 sets for an unchanged fingerprint. That bound limits how long an input the key misses can delay the rule.
- **What it costs.** A pass evaluates the layout only when a candidate has a capacity failure on record or has just failed with one. Parked candidates share one evaluation. Any apply attempt, applied or failed, may write a rule, so the next use evaluates the layout again. A refusal therefore records the layout it met, not the layout from before an earlier rule in the same pass landed. A key that cannot be evaluated makes the candidate retry, as before.

Other failure codes are retried on every cycle, as ADR-0594 specifies.

### Failure meaning

`layoutCapacityKey` is diagnostic and rebuildable. A missing, malformed, or stale key makes the candidate retry. It never drops the candidate, never applies it, and never hides its failure.

The key is read just after the refusal, not at the moment of it. If another writer, such as publication, a pull, or the owner, removes a document in that window, the record names a layout that would already accept the rule. The candidate then waits for the next layout change or for the hour. The window is one repository scan long.

The failure file keeps at most 64 records and drops the oldest `lastFailedAt` first. A parked record keeps its `lastFailedAt`, so past 64 failing candidates a parked one is dropped first and its candidate is retried on every cycle again.

### Privacy

The key is a digest of layout policy, counts, and code constants. It carries no rule text or paths.

## Consequences

- With the 11 `axli` candidates parked, each cycle pays one layout evaluation instead of 11 full apply attempts. Before this change, those attempts cost 20.9 seconds of CPU per cycle.
- The first cycle after upgrade retries each recorded candidate once, because older records have no key. From then on, the candidates are parked.
- Parking does not land the rules. Generated rules still go into one flat directory, so `axli` cannot apply them until its layout allows more documents there. Attention keeps reporting the 11 failures. [ADR-0684](0684-bound-the-owner-rule-folder-by-what-context-delivers.md) raises that folder's limit to the 64 rules context delivers. Giving generated rules more than one directory is a separate decision, tracked from #762.

## Verification

- `apps/cli/test/instruction-candidate-owner-apply.test.ts` fills `docs/instructions/generated/` to its limit. It checks four things: the refusal records its key; a second pass leaves the record unchanged; a pass after an hour retries once; and freeing a slot applies the rule and clears the record.
- The same file applies one of two refused candidates after a slot frees. It checks that the other stays parked on the layout it met after that rule landed, and applies once another slot frees.
