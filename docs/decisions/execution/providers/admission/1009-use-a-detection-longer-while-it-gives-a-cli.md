# ADR-1009: Use a detection longer while it gives a CLI

Status: `accepted`
Decision date: 2026-12-27
Amends: [ADR-0536](0536-admit-provider-clis-by-contract.md) (how often detection reruns)

## Context

Every background call first resolves its provider CLI under one lock for the whole host (ADR-0536). When the last detection is older than 60 seconds, that resolution looks for the CLIs again: it starts the owner's interactive login shell (ADR-0762), and every other background call of every repository waits behind it.

The knowledge host runs in the background band of macOS, so the owner's work comes first. There the shell is slow when the Mac is busy. Measured on the owner's Mac on 2026-12-27 with the built package, at a load of 30 to 37, a resolution took 4.4 and 7.6 seconds with a detection due, and 60 and 179 ms (p50 of 25, two runs) without one.

The check of agents' memory against the owner rules (ADR-0973) pays for this most. It is meant to rest as long as an answer took (ADR-0991), but the code also counted the time before the question, so a slow resolution cost it twice. Two samples of the installed 0.106.3:

| Sample                                         | Load 5 to 12 | Load 20 to 47 |
| ---------------------------------------------- | ------------ | ------------- |
| Length, and calls of the check in it           | 240 s, 22    | 420 s, 19     |
| Share of the time the lock was held            | 10%          | 31%           |
| Mean rest that ADR-0991 asks for               | 5.4 s        | 11.4 s        |
| Mean time from an answer to asking for the gap | 6.6 s        | 22.6 s        |

So this cost is one of a busy Mac. On a quiet one the least rest of four seconds and the other background calls set the pace, and this decision changes little.

## Decision

- **A detection stands for ten minutes for a resolution that selects a CLI from it.** The resolution first uses the last detection. Only when it selects nothing does it look for the CLIs again, in the same resolution.
- **In every other case a detection stands for 60 seconds, as before.** That covers a CLI that no longer runs, one whose provider is paused, and a repository that allows no admitted provider. An unchanged file proves none of these, so it is not used as proof.
- **The ten minutes need the `PATH` of the owner's interactive login shell.** The plain login shell that ADR-0762 falls back to may name fewer CLIs, so its answer stands for 60 seconds. The private cache keeps which of the two answered as `interactiveLogin`. A cache without that field, as an older build writes it, counts as the fallback, and an older build ignores the field.
- **The time counts from the detection.** Use does not extend it. Observers that only read the cache follow the same rule.
- **A paused provider is probed at most once in a resolution**, also when it looks again.
- **The rest of ADR-0991 counts only the answer.** The time before the question used nothing of the provider. `packages/repository-knowledge-runtime/src/agent-memory-canon-call.ts` asks the question and takes that time.

Nothing else of ADR-0536 changes. Each resolution still observes every candidate path, reads the owner's overrides, and checks the pause. `packages/repository-knowledge-runtime/src/provider-cli-detection-schedule.ts` holds both times and the rule, `packages/repository-knowledge-runtime/src/provider-cli-admission.ts` applies it, and `packages/repository-knowledge-runtime/src/provider-cli-store.ts` owns the cache.

## Consequences

- A repository that selects a CLI starts a login shell at most every ten minutes. One that selects none still starts one a minute while it has work, and other repositories still wait behind it. The lookup stays under the lock: outside it, each repository with a detection due would start its own shell at the same time, on a Mac that is already busy.
- A CLI installed where only the login shell finds it, or a changed login `PATH`, is noticed up to ten minutes later while another allowed CLI can be selected. One in a well-known location, or named in `~/.lervo/provider-clis.json`, is still seen by the next resolution.
- The check asks more often on a busy Mac, never more than one call at a time on the host, and it still rests as long as each answer took.

## Rejected alternatives

- **Let the detection stand while the admitted file is unchanged.** The first version of this change did. A CLI whose interpreter was removed, or whose provider was paused while another CLI was newly installed, then left a repository without a CLI for ten minutes instead of one.
- **Raise the priority of the knowledge host.** Its work would then compete with the owner's work for the same processors.
- **Send each lesson with more or all of the rules, so that fewer calls are needed.** Measured on 83 entries: with all rules in one call the check named 7, 6, and 6 of the contradictions it names with rules in parts of 24,000 characters (14, 14, and 15), and with two parts at most 13, 11, and 12. The bar set before the runs was 13.5.

## Verification

`packages/repository-knowledge-runtime/test/provider-cli-detection-schedule.test.ts` counts login shell lookups through whole resolutions, and `packages/repository-knowledge-runtime/test/agent-memory-canon-pace.test.ts` covers the rest. Each condition above has a test that fails without it.

The built package before this change was compared with the first version of it, whose detection stood as long when a CLI was selected, in six pairs of 130 seconds, showed less time in resolutions (median 22 s to 10 s) but no more calls (median 17 in both). The gain in the installed product, calls and settled entries of one day in two repositories, is not known yet.
