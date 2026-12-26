# ADR-0894: Wait for Git without holding the other repositories

Status: `accepted`
Decision date: 2026-12-23
Amends: [ADR-0461](../../../operations/services/0461-drive-resident-runtime-service-work-from-changes-not-timers.md) (how the change fence runs Git), [ADR-0486](../../semantics/0486-regenerate-stale-semantic-candidates-and-reuse-repository-observation.md) (how discovery captures its sources)
Amended by: [ADR-0976](0976-await-the-checks-that-guard-no-write.md) (current fences and verification evidence await too)
Related: [ADR-0566](../../../operations/services/0566-fence-every-durable-convergence-write-exactly.md) (the fences that stay synchronous), [ADR-0597](../0597-keep-idle-and-non-owner-residents-off-the-repository.md) (the non-owner fence, which starts no Git)

## Context

One resident process serves every registered repository on the Mac. A synchronous call in it stops the event loop, so every other repository's cycle, timer and process answer waits for that call.

The change fence ran two Git processes synchronously, with no time limit: `rev-parse` and `status`. Every resident cycle of an owner starts with that fence. Discovery's source capture ran five more the same way.

The installed knowledge host's own cost lines (`knowledge-host.log`, up to CLI 0.105.3, read on 2026-12-22) name how long the loop stood still:

| Scope                          | Longest call | CPU in that time | When                 |
| ------------------------------ | ------------ | ---------------- | -------------------- |
| `fingerprint`                  | 30,264 ms    | 26 ms            | 2026-12-21T12:54:49Z |
| `fingerprint`, on 0.105.3      | 12,819 ms    | 41 ms            | 2026-12-22T14:25:38Z |
| `convergence/discover/capture` | 20,764 ms    | 806 ms           | 2026-12-22T04:42Z    |

Over 522 `fingerprint` calls the median was 263 ms and the 95th percentile 3,996 ms. 22 calls took 5 s or longer and 3 took 10 s or longer. CPU time is the whole process's, so 41 ms of CPU in 12.8 s shows a process that waited, not one that computed.

A stop longer than a child's time limit also loses that child's answer, or reports a timeout for a Git that had already finished.

These lines do not say why Git was slow. The host was swapping (6.8 to 7.3 GB of 8 GB) and its disk was busy while it was watched, but nothing measured ties a slow call to either. For `capture`, the lines do not separate Git from file reads.

## Decision

- **The change fence awaits its Git.** `convergenceRepositoryDigest` and the resident fingerprint return promises. Their commands, order, output and failure meaning are unchanged. They still have no time limit, so no answer can be lost to one.
- **Discovery's capture awaits its Git, and gives other work a turn after every 64 files.** It is safe because discovery compares the repository fence before and after it. A change that lands in between differs from the closing fence, and the observation is made again.
- **One sequence, two runners.** The order of a capture and all its checks are written once, as steps. One runner blocks and one awaits. A capture cannot come to check less in one of them.
- **Fences next to a write stay synchronous.** ADR-0566 allows no unrelated await between an exact fence and the write it guards. `captureConvergenceSources`, which exact and current fences use, is unchanged.

## Consequences

- A slow Git in one repository's fence or discovery delays that repository only.
- Git does not get faster. A cycle whose Git takes 12 s still takes 12 s, and a Git that exceeds its own time limit still fails.
- Fences of different repositories can now overlap. Before, the blocked loop ran them one at a time. Each repository still runs its own Git processes one after another, so the bound is one such process per repository.
- **Remaining gap:** the captures of exact and current fences still stop the loop. The same log shows `discovery.assert_current/capture` at up to 28,697 ms per call and `discovery.settle/capture` at up to 12,426 ms. A current fence only decides whether work is worth doing, so it could await too; an exact fence cannot without another way to guard its write.

## Verification

`packages/repository-knowledge-runtime/test/resident-git-event-loop.test.ts` holds every Git until a timer of the same process releases it, so a caller that blocks the loop fails. All four tests fail on the synchronous code:

- the fence gives the same digest as with a direct Git, and its two processes are counted once in the `fingerprint` scope;
- discovery's capture equals the synchronous one;
- no more than 64 files are observed between two turns of the loop;
- a source edited after it was read is captured again.

The effect on the installed host is not measured yet. After release, the same cost lines show whether `fingerprint` still takes seconds, but not whether the loop stood still during them.
