# ADR-1007: Hold a detection while its admitted CLI is unchanged

Status: `accepted`
Decision date: 2026-12-27
Amends: [ADR-0536](0536-admit-provider-clis-by-contract.md) (how often detection reruns)

## Context

Every background call first resolves its provider CLI under one lock for the whole host (ADR-0536). When the last detection is older than 60 seconds, that resolution looks for the CLIs again: it starts the owner's interactive login shell (ADR-0762), and every other background call of every repository waits behind it.

The knowledge host runs in the background band of macOS, so the owner's work comes first. There the shell is slow. Measured on the owner's Mac on 2026-12-27 with the built package, at a load of 30 to 37:

| Step, in the background band              | Time                                        |
| ----------------------------------------- | ------------------------------------------- |
| Resolution with a detection due           | 4.4 s and 7.6 s (2 runs)                    |
| Resolution with a detection that stands   | p50 60 and 179 ms, max 1.7 s (2 runs of 25) |
| Check that the admitted file is unchanged | under 1 ms                                  |

In the installed 0.106.3 the lock was held 51 of 180 seconds. Five holds of 4.8 to 17.1 seconds made up 45 of those 51. The check of agents' memory against the owner rules (ADR-0973) is the caller that shows it most: it rests as long as its last call took (ADR-0991), so it pays the wait twice, and a call refused for want of a gap has paid it too. It settled 98 entries of one repository in 3.3 hours and was due 3,719 more.

What the shell found was the same each time. The admitted file had not changed since the day before.

## Decision

- **A detection stands for ten minutes while it holds an admitted CLI whose file is unchanged.** The CLI belongs to a provider the delegation allows, is one the resolution could select from that detection, and has the same real path, device, inode, size, and modification time.
- **In every other case a detection stands for 60 seconds, as before.** That covers a host where no allowed provider is admitted, an admitted file that was updated, retargeted, or removed, and a login shell that failed or timed out.
- **The time counts from the detection.** Use does not extend it.
- **Observers that only read the cache follow the same rule.** They start no login shell while the detection stands.
- Nothing else of ADR-0536 changes. Each resolution still observes every candidate path, reads the owner's overrides, and checks the pause. Each provider call still checks the file, and a dispatching script still reruns `--version`.

`packages/repository-knowledge-runtime/src/provider-cli-detection-schedule.ts` holds both times and the rule.

## Consequences

- The host starts at most one login shell in ten minutes for this, instead of one a minute.
- A CLI installed in a directory that only the login shell names is noticed up to ten minutes later when another allowed CLI is already admitted. One in a well-known location, or named in `~/.lervo/provider-clis.json`, is still seen by the next resolution, because those paths are candidates whether or not a file is there.
- A change of the login `PATH` reaches background calls up to ten minutes later in the same case.

## Rejected alternatives

- **Raise the priority of the knowledge host.** Its work would then compete with the owner's work for the same processors.
- **Skip the resolution and reuse its result.** What is left of a resolution without the shell is a small part of the time, and its checks notice a changed file.
- **Send each lesson with more or all of the rules, so that fewer calls are needed.** Measured on 83 entries: with all rules in one call the check named 7, 6, and 6 of the contradictions it names with rules in parts of 24,000 characters (14, 14, and 15), and with two parts at most 13, 11, and 12. The bar set before the runs was 13.5.

## Verification

`packages/repository-knowledge-runtime/test/provider-cli-detection-schedule.test.ts` counts login shell lookups through whole resolutions: the ten minutes and their end, the observer, an updated file, a removed file, a repository without an admitted provider, a CLI only another caller named, a failed login shell, and a clock that went back.

The result in the installed product, calls and settled entries of one day in two repositories, is not known yet.
