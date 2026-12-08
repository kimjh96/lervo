# Mac host resource use, 2026-12-08

Status: `recorded`
As of: 2026-12-08

This records how much CPU, memory, and model tokens Lervo 0.94.0 used on the single Mac host (owner rule `rule_d7e163dd`) while eight agents worked in the `lervo` project. It is the baseline for removing only measured waste. Each removal adds its before and after figures below. No load was generated, no inspector was attached, and no Lervo process was signalled, sampled, or restarted.

## Method

- Processes: `ps -axo pid,ppid,rss,time,pcpu,command` every 30 s, 120 samples, 2026-12-08T02:23Z to 03:23Z. CPU % is the difference in cumulative CPU time between two samples of the same PID divided by 30 s. Processes are grouped by command line.
- Background knowledge: the knowledge host writes one JSON line per repository cycle with per-scope CPU microseconds, wall time, and git processes. The lines carry no time and the log keeps growing, so the window is a fixed line range: the first 733 cycle lines after the rotation at 2026-12-07T16:00Z, which are file lines 1 to 739 (the other 6 are convergence failure messages). At the log's rate of about 64 lines an hour they end near 2026-12-08T03:30Z, about 11.5 h. One script computed every figure below from that range. Scopes nest and a scope's time includes its nested scopes, so totals add only top-level scopes, and a breakdown adds only the direct children of one scope.
- Tokens: `resource.usage.recorded` events of the `knowledge_worker` channel in the `lervo` event store with `occurred_at` from 2026-12-07T02:00Z up to, not including, 2026-12-08T02:00Z, grouped by stage.
- Hooks: `lervo agent memory report --since 2026-12-08T01:00Z --json`.

## Limits

- No idle window. Agent sessions used at least 5 % CPU in every interval, so "idle" here is the quietest quarter of intervals by agent CPU, and "busy" is the busiest quarter.
- Short-lived processes are undercounted. A hook or a `claude --print` call that starts and ends between two samples is never seen, so the provider hook and AI call rows read 0 %.
- The Lervo AI calls' own CPU is not in the knowledge host's figures: the provider runs as a child process.
- The raw `ps` samples are not kept in the repository, because their command lines carry local paths, so the process table cannot be checked again from source; only its sums can.

## CPU and memory per process

Means over 119 intervals of 30 s. CPU is per cent of one core.

| Process                                            | Quiet CPU % | Busy CPU % | Mean CPU % | p10 / p90  | RSS median MB | RSS max MB |
| -------------------------------------------------- | ----------- | ---------- | ---------- | ---------- | ------------- | ---------- |
| Knowledge host (`knowledge worker --watch --host`) | 18.1        | 23.5       | 21.4       | 2.7 / 49.7 | 585           | 1379       |
| `application serve --stdio`                        | 13.0        | 18.6       | 17.6       | 4.4 / 31.0 | 268           | 623        |
| Context server, main lane                          | 7.0         | 11.7       | 9.7        | 3.4 / 17.0 | 311           | 427        |
| Context server, lane 2                             | 4.4         | 8.0        | 6.4        | 1.6 / 12.4 | 301           | 426        |
| Context server, lane 3                             | 1.8         | 2.8        | 2.9        | 0.0 / 6.8  | 266           | 356        |
| Lervo.app                                          | 3.1         | 4.0        | 3.6        | 2.7 / 4.7  | 87            | 150        |
| Short `lervo` commands                             | 0.1         | 1.8        | 1.3        | 0.0 / 0.5  | 465           | 3462       |
| Agent sessions (`claude`), all                     | 6.5         | 12.2       | 9.2        | 6.3 / 12.6 | 3813 (sum)    | 5354 (sum) |

Lervo's own processes used 62.9 % of a core on average: 47.4 % in the quiet quarter and 70.6 % in the busy one. The agents they serve used 9.2 %. The correlation of each Lervo process's CPU with agent CPU was weak (0.11 to 0.33), so most of Lervo's CPU does not follow agent activity.

Cumulative CPU time read once at 2026-12-08T03:24Z agrees: `application serve` 30:44 over 3:40 elapsed (14 %), the knowledge host 50:54, the context server's main lane 21:34.

## Background knowledge CPU by stage

Top-level scopes summed to 9,643 s over the 11.5 h log, 23 % of a core, which matches the knowledge host's 21.4 % above.

| Repository | Cycles | CPU s | CPU s per cycle | Largest scopes (s)                                                       |
| ---------- | ------ | ----- | --------------- | ------------------------------------------------------------------------ |
| `digimon`  | 388    | 5,127 | 13.2            | convergence 4,756; freshness preparation 130; retention 113              |
| `lervo`    | 252    | 4,256 | 16.9            | owner turns 1,857; convergence 1,289; terminal skills 490; practice 216  |
| `axli`     | 67     | 137   | 2.0             | owner turns 85; terminal skills 52 (`repository_base_has_other_commits`) |
| `argo`     | 17     | 76    | 4.5             | convergence 39; artifact retention 21                                    |
| others     | 9      | 48    | —               | —                                                                        |

- `digimon` convergence was working through queued stages (canonical review 131 cycles, canonical integration 92, assessment 73, normalization 54). Its assessment runs spent 1,569 s, of which provider polling and capture took 373 s: polling 311 s, which includes 141 s of capture, and capture outside polling 62 s. This is work, not waste.
- `lervo` owner turns took a median 7.7 s of CPU per cycle. Only 658 s of its 1,857 s fall in a named sub-scope (the repository scan 647 s, owner rules 11 s). Its seven steps (instruction capture, rule scope, rule enforcement, turn judgment, day report, rule repeats, agent memory) had no scopes of their own in 0.94.0, so the other 1,199 s cannot be attributed from this log.
- Repository scans read from scratch cost 1,648 s in all. In `lervo`, 223 fresh scans in 252 cycles took 4.41 s each (983 s), while a reuse check took 0.58 s. The checkout stayed at `b06127f35` for the whole window, and freshness reported `unchanged` in 243 cycles. A scan is kept for reuse only within one cycle ([ADR-0706](../../decisions/knowledge/repository/source-intake/0706-share-one-repository-scan-across-a-knowledge-worker-cycle.md)), so the first scan of every cycle reads the unchanged repository again.

## Model tokens of background knowledge

From 2026-12-07T02:00Z to 2026-12-08T02:00Z, one usage event per provider turn.

| Stage                         | Turns | Input     | Cached input | Output  |
| ----------------------------- | ----- | --------- | ------------ | ------- |
| Owner rule turn judgment      | 749   | 5,929,868 | 888,282      | 234,072 |
| Instruction capture           | 13    | 435,371   | 99,420       | 8,410   |
| Canonical baseline assessment | 5     | 214,526   | 0            | 8,451   |
| Owner rule scope              | 2     | 167,179   | 0            | 738     |
| Independent canonical review  | 4     | 164,802   | 791          | 3,441   |
| Agent memory canon check      | 10    | 99,083    | 5,656        | 1,810   |

Two more stages took one turn each and 4,923 input tokens together. Turn judgments are 84 % of the 7,015,752 background input tokens: 7,917 input tokens per judgment on average, 15 % of them cached.

## Hooks

168 hooks since 01:00Z: wall p95 466 ms, CPU p95 367 ms, verdict `missed`. 0.94.0 does not contain #1425 (the hook's git spawn and cold ledger fold), so hooks are measured again after the next CLI release. Each `PreToolUse` carries the every-reply owner rules, about 1.8 k characters; this is intended ([knowledge delivery](../../specifications/knowledge/knowledge-store/delivery.md)) and is reported, not removed.

## Candidates

Ranked by measured CPU or tokens. A candidate is removed only after its cause is confirmed in code or logs.

1. Repeated scans of an unchanged repository across knowledge cycles: up to 983 s per 11.5 h in `lervo` alone (about 2 % of a core). The scan reuse scope closes at the end of each cycle. Keeping scans past the cycle is not a removal: ADR-0706 measured the heap after GC at about 290 MB instead of 120 MB when scans outlived their cycle. What to find instead is why the owner-turn steps scan a repository that did not change; 647 s of the 983 s ran under `owner_turns/scan`.
2. Unattributed owner-turn CPU in `lervo`: 1,199 s per 11.5 h. Each of the seven steps now runs in its own cost scope (`instruction_capture`, `rule_scope`, `rule_enforcement`, `turn_judgment`, `rule_report`, `rule_repeats`, `agent_memory` under `owner_turns`), so the next host log names the step and the step that scans.
3. `application serve`: 13 % of a core in the quiet quarter. Its watches wake on changes, not timers ([ADR-0461](../../decisions/operations/services/0461-drive-resident-runtime-service-work-from-changes-not-timers.md)): the work link on work-ledger events (about 250 an hour), the list watch on registry and launch files. The rest is core-link requests and provider stream decoding, which have no cost record, so no cause is named yet.
4. Turn judgment input: 5.9 M tokens a day at 15 % cache hits. The prompt's stable prefix and its cache use are not yet examined.
