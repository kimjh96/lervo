# Knowledge store baseline and verification

Status: `baseline recorded`
As of: 2026-11-30

This is the before-and-after evidence for [ADR-0687](../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md). The baseline was measured before any change. The verification section defines when the move is complete for a repository.

## Baseline

Sources:

- The 03:06Z lifecycle audit of the lervo repository on the Mac (event history from 2026-11-28T00:08Z) and of axli (from 2026-11-21).
- The 03:09Z cross-check of the WSL host by Sena. The lervo convergence owner moved to WSL at 02:01Z.
- A 05:21Z snapshot of the lervo main checkout: the instruction capture queue, `lervo knowledge freshness status`, and `lervo application attention`.

Every number was read without writing to any repository.

### Delivery

| Measure                                        | lervo                   | axli                   |
| ---------------------------------------------- | ----------------------- | ---------------------- |
| Owner rule deliveries prepared                 | 15.8% (3,337 of 21,087) | 6.6% (1,686 of 25,374) |
| Omitted for space                              | 84.2%                   | 93.4%                  |
| Turns that received every owner rule           | 0 of 1,191              | 0                      |
| Turns with documents selected                  | 151 (12.7%)             | 0                      |
| Turns with documents loaded, injected, or used | 0, 0, 0                 | Not applicable         |
| Turns where 3 of 18 rules were prepared        | 971 (82%)               | Not measured           |
| Cached-base deliveries declined because busy   | 614 of 674              | Not measured           |
| Owner rule files in the repository at 05:21Z   | 18                      | 52                     |

Every turn was `unmanaged`, so injection and use could not be observed. The compact context was cut at 600 bytes.

### Intake

| Measure                   | lervo                                                                 | axli            |
| ------------------------- | --------------------------------------------------------------------- | --------------- |
| Capture queue             | 32 of 32 at 03:06Z and at 05:21Z                                      | Not measured    |
| Queue contents at 03:06Z  | 7 owner turns, 17 `[Lervo room]` messages, 8 task notifications       | Not measured    |
| Turns evaluated           | 71 in 65 capture cycles, 0 rule candidates                            | 49, 1 candidate |
| Turns skipped for budget  | 127                                                                   | 150             |
| Turns dropped unevaluated | Not countable: not recorded, and `expiredCount` does not include them | Not countable   |
| WSL capture queue         | 0: owner turns arrive only on the Mac                                 | Not applicable  |

### Rule and document lag

| Measure                                       | lervo                                                                              |
| --------------------------------------------- | ---------------------------------------------------------------------------------- |
| Accepted rule to `main` (3 rules, 2026-11-29) | Median 6h07m, range 5h50m to 6h41m                                                 |
| Rules accepted after 2026-11-29T09:26Z        | 0                                                                                  |
| Publication pull requests since 2026-11-24    | 23: 21 merged, 1 closed, 1 open                                                    |
| Publication time to merge                     | Median 12 minutes, maximum 611 minutes (#708); since 2026-11-28 median 114 minutes |
| Publication holds and merge failures          | Not countable: one state file is overwritten and no event is written               |
| Canonicalization stage records                | 164 on the Mac, 30 `current`; 14 on WSL after 02:01Z, 4 `current`                  |
| `knowledge_capacity_unavailable`              | 45 on the Mac, 0 on WSL; 201 in axli                                               |
| Stale documents                               | 128 of 267 evaluated                                                               |
| Unevaluated documents                         | 1,448                                                                              |
| Freshness edits applied per day               | 1, 3, 0 (2026-11-28 to 2026-11-30); axli 0 over 3 days                             |
| Freshness debt at 05:21Z                      | 4 held for `budget_exceeded`, 1 awaiting review                                    |
| Longest knowledge stop                        | 28h43m (2026-11-28T02:30Z to 2026-11-29T07:13Z), never shown to the owner          |

### Gaps that could not be measured

1. Publication holds and merge failures, because no event records them.
2. Intake turns dropped before evaluation, because the queue drops its oldest turn without a record.
3. Injected and used owner rules, because every turn was `unmanaged`.

ADR-0687 closes each gap with an event; [the knowledge store contract](../../specifications/knowledge/knowledge-store/events.md) defines them.

### Pre-tool hook latency

Rollout step 2b measured the pre-tool hook before telling rule changes at every tool call it covers ([delivery](../../specifications/knowledge/knowledge-store/delivery.md#next-tool-call-after-a-change)).

- **Setup:** the Mac, on 2026-12-01 between 09:00Z and 09:20Z, at a load average of 11 to 18 with the team's sessions running. The repository had this repository's 21 owner rule files, its authority was `repository`, and its writer was at schema 20.
- **Runs:** four runs of 120 calls per tool (`Read`, `Bash`, `Write`), with a hosted agent session, and 30 calls that each told a changed rule. Runs 2 to 4 also started the hook as a whole process 40 times each.
- **Host store:** the host's store held 680 delivery events and no version, so the steady state reads no version history.

| Measure, 95th percentile                   | Runs 1, 3, 4              | Run 2, right after a full build |
| ------------------------------------------ | ------------------------- | ------------------------------- |
| Hook in process, `Read`                    | 14 to 21 ms               | 113 ms                          |
| Hook in process, `Bash`                    | 3 to 8 ms                 | 43 ms                           |
| Hook in process, `Write`                   | 3 to 8 ms                 | 54 ms                           |
| Telling a change, with `git diff --cached` | 28 to 55 ms               | 216 ms                          |
| Whole hook process, Node start included    | 181 to 187 ms (runs 3, 4) | 533 ms                          |

The fast path stays under 100 ms outside the run that followed a build, so the hook keeps every tool. The whole-process cost is the 2a hook's own, which already runs on each covered call. The served path through the resident context server was not measured separately.

### Git hook gate latency

The Git hook gives `lervo knowledge gate` 2 seconds before it lets the action run. Review point 4 on #878 asked for the held path of the CLI as installed, since it does the most work.

- **What ran:** the CLI's release bundle (`apps/cli/dist/bin.js`) built from the pull request head. Each held run paid the whole path: CLI start, root resolution, store open, the rules read, the CAS reads of earlier text, and `git diff --cached`.
- **Setup:** the repository from the hook latency runs above, with a hosted agent session that had received every rule with no narrower scope, three of those rules changed, and 20 staged files. Before each run, the session's state was restored, so every held run told the same three changes again.
- **Runs:** on the Mac on 2026-12-01 between 09:40Z and 10:00Z, at a load average of 4 to 7. Three runs were sequential, and three ran at the same time.
  - Each run made 40 held calls of the gate, by an agent session.
  - Each run made 40 allowed calls of the gate, by a person.
  - Each run made 20 `git commit`s through the installed `pre-commit` hook, with `lervo` resolving to the same bundle.

| Measure                       | p95           | Maximum  |
| ----------------------------- | ------------- | -------- |
| Gate, held, exit status 3     | 305 to 511 ms | 843 ms   |
| Gate, allowed                 | 259 to 526 ms | 596 ms   |
| `git commit` through the hook | 346 to 576 ms | 1,028 ms |

All 120 commits through the hook were held, and none failed open: no marker line was written. The slowest commit, with three runs competing, took about half the 2-second budget. Neither the budget nor the `git diff --cached` step changes.

## Verification

The move is complete for a repository when all six checks pass there. Checks 1, 2, and 4 each include at least one Claude session and one Codex session. Each result is posted in the main room, recorded in the plan item, and recorded as a check in `knowledge.migration.recorded` with `phase: verified`.

1. **Change to delivery.** For a rule change, measure the time from `knowledge.version.published` to the first `knowledge.delivery.recorded` (trigger `tool_call` or `gate`) for every session working at that moment. Pass: each session is judged by its own observed capability. A `next_tool_call` session receives the change at its next tool call that its hook covers, and a `consequential_action_only` session at its next enforced action or prompt. Codex sessions without a trusted hook path, and every managed Codex session, are `consequential_action_only`. Report the median and maximum per agent, and the pre-tool hook's 95th-percentile latency.
2. **Hit rate per turn.** For every turn, count `selected`, `loaded`, `injected` (`observed` or `unknown`), and `used`, and name every omitted rule ID. Pass: every applicable owner rule is loaded or named as omitted, no hook output exceeds the adapter's `contextCharacterLimit`, and the delivery table above is reported again beside the new numbers.
3. **Same version everywhere.** Agents on different branches and worktrees, on one host and across Mac and WSL, record the same `manifestDigest` at the same hook. Pass: zero skew on one host. Report cross-host skew; it must equal replication time.
4. **Hub or network down.** Stop the Hub while agents are mid-turn. Pass: replicas report it unreachable within 45 seconds of the last heartbeat; each current turn runs to completion against the read-only copy, and deliveries say the Hub is unreachable; a new owner rule is recorded as `knowledge.write.held` and reaches no agent; consequential actions run with `versionVerification: unverified` in `knowledge.action.checked`. After the Hub returns, the rule becomes a Hub version, or an owner-against-owner conflict, and reaches every working agent, on both hosts, at its next tool call or enforced action. No session is held again for a rule-set digest it already acknowledged.
5. **Freshness throughput.** Over the 7 days after apply, the stale document count does not grow above the baseline (128 in lervo), and every proposal older than 7 days has raised `knowledge_proposal_aged` attention. Report proposals offered, applied, declined, and aged, counted from `knowledge.proposal.recorded`.
6. **Regression list.** Every item in [the regression list](knowledge-store-regression-list.md), re-checked in every repository with the check it names.
