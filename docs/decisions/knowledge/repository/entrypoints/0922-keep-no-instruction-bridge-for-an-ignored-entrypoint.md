# ADR-0922: Keep no instruction bridge for an entrypoint Git ignores

Status: `proposed`
Decision date: 2026-12-24
Amends: [ADR-0185](../0185-profiled-provider-instruction-bridge.md) (which repositories have a bridge)
Related: [ADR-0433](../canonicalization/0433-own-background-knowledge-for-every-repository-change.md), [ADR-0610](../../maintenance/0610-write-lervo-effects-only-on-the-base-branch-as-commits.md), [ADR-0872](0872-plan-the-instruction-bridge-after-migration-creates-agents.md), [ADR-0912](0912-rebind-the-instruction-bridge-in-the-change-that-rewrites-its-entrypoint.md), `pli_5038b96300dd27b467aac70f`

## Context

A bridge is a pair: a `CLAUDE.md` that imports `AGENTS.md`, and a tracked record that binds the bytes of both. The scan leaves out untracked files that Git ignores (ADR-0433), and a commit never carries them.

One repository on the installed Mac lists `CLAUDE.md` in its `.gitignore`. On 2026-12-23T18:58Z its lifecycle verification reached the bridge for the first time. Lervo wrote `CLAUDE.md`, and committed the record and the generated index without it. From the next cycle on, the scan did not see the file while the plan found it on disk, so planning failed with `knowledge_reconciliation_conflict`: "The provider instruction target does not match the scan." The host log holds 23 such failures up to 23:05Z that day, and they continued after that. In a fresh clone the same record would name a file that is not there.

Of the 12 repositories in the Lervo projects location on that Mac, only this one ignores `CLAUDE.md`.

## Decision

- When the scan holds no `CLAUDE.md`, the bridge plan asks Git whether it ignores that path, with `git check-ignore`. This answers for a file that does not exist yet, which `git status` cannot. A tracked file is never ignored, even when a pattern matches it.
- When Git ignores the path, the repository keeps no bridge. Lervo does not create, read, or change `CLAUDE.md`. Without a record, the plan is `current` and has no operations.
- When the repository holds a record from an earlier version, the plan is `ready`. It deletes the record and refreshes the generated knowledge that named `CLAUDE.md`, in one transaction. The record is Lervo's own file, so no review is needed, and its commit can be undone like any effect (ADR-0610).
- A layout migration that rewrites `AGENTS.md` removes the record in the same case instead of rebinding it.
- The plan reports the target as `git_ignored` with no hashes. `lervo knowledge instruction bridge` says that Git ignores the file and that no bridge is kept.
- Every other difference between the scan and the file on disk still fails with `knowledge_reconciliation_conflict`.

### Alternatives

- Read the ignored file from disk and keep the record. Rejected: the record would not hold in a clone, and the generated index would gain and lose `CLAUDE.md` at every pass.
- Let lint accept a record whose target is missing. Rejected: lint exists to report that state.
- Add `CLAUDE.md` to Git, or change `.gitignore`. Rejected: the ignore rule is the owner's choice.

## Failure and privacy

No event or failure code is added. The bridge receipt's `targetAfterHash` is `null` when only the record was removed. If Git does not answer within its limit, planning fails and nothing is written. Outside a Git work tree, or when Git refuses the question, nothing counts as ignored, as in the scan.

## Consequences

- Claude reads `AGENTS.md` in such a repository only when the person's own `CLAUDE.md` imports it. Lervo's hooks still deliver its rules there.
- A `CLAUDE.md` that Lervo wrote before this change stays on disk. It is a working import, and an ignored file has no undo.

## Verification

- `packages/repository-knowledge/test/instruction-bridge-ignored-target.test.ts`: an ignored target that is absent, one that a person wrote, a record left by an earlier version, a clone without the file, a layout migration, and a tracked file that a pattern also matches.
- `packages/repository-knowledge-runtime/test/lifecycle-ignored-bridge.test.ts`: lifecycle verification removes the record, commits the removal, and plans no bridge again.
- Installed result: unknown until a build with this change runs there. Then read whether that repository's three pending lifecycle items fall and whether the conflict appears again.
