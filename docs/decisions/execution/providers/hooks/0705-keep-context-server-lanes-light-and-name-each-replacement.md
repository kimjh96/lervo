# ADR-0705: Keep context server lanes light and name each replacement

Status: `accepted`
Decision date: 2026-12-04
Amends: [ADR-0645](0645-answer-an-unserved-prompt-from-the-cached-base.md), [ADR-0677](0677-serve-concurrent-hooks-in-context-server-lanes.md), [resident context socket](../../../../specifications/execution/stage-observation-and-performance/compact-terminal-context/resident-context-socket.md)
Related: [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md)
Amended by: [ADR-0711](0711-exit-a-context-server-process-only-for-work-still-running.md) (no exit for time alone; `overran` is no longer a reason), [ADR-0722](0722-warm-the-context-server-only-in-a-quiet-time-and-name-the-work-behind-each-exit.md) (warming waits for a quiet time and one checkout; each exit names the work still running)

## Context

On 2026-12-03, from 13:45 to 15:44 UTC, the Mac's memory was sampled once a minute while the team worked. The context server ran as three processes: the server and lanes 2 and 3, at about 250 MB each. Together they grew from 728 MB to 936 MB at 21% average CPU. The server was replaced around 15:22 and 15:23. Everything below was read from the host without touching a running Lervo process, or measured on the same runtime in a separate process.

- **What replaced the server.** The follower's log showed release v0.81.1 current at every cycle and no crash trace, and the runtime pointer had not moved since 12:32. Three servers exited within 51 seconds, each leaving a stats temporary cut short by `process.exit`: at 15:23:10, 15:23:46, and 15:24:01. The next server started at 15:24:02. So the servers left through the overrun exit (code 75), not through a runtime change, an idle timeout, or a crash. Nothing recorded which overrun cause applied. A prompt served from 15:23:07 answered after 6.97 s, with 5.8 s of lifecycle inspection and 2.3 s of event commit. It ran right after the first exit, while the fresh server warmed the four checkouts it remembered.
- **The cached base was never written.** Since 2026-12-01 (ADR-0687 delivery), base preparation reads no owner rules. A base was still written only when it held an `Applied owner rules` line. The store's base directory held 57 `.retry` files and no base. Every served prompt whose checkout's retry was five minutes old still prepared a base under a one-second deadline, and a read that reached the deadline made the process exit as after an overrun. The launcher had no base to print for a prompt the server could not take.
- **What a lane holds.** A lane that loaded the runtime and served nothing held 154 MB of footprint, 19 MB of it JavaScript heap. One prompt preparation raised that to 242 MB. After a forced collection, 17 MB of JavaScript stayed live, and 16 MB of it was one string: the runtime's own source. No cached base, document, or ledger stays in a lane. The rest is heap that V8 keeps after the work, plus malloc memory. The running processes matched: lane 3 held 116 MB of V8 heap pages in 188 MB of footprint, and the server held 294 MB.
- **The source string.** Twenty-three lines of the 8 MB runtime held characters above Latin-1, so V8 kept the whole source at two bytes a character. An ASCII copy loaded in 131 MB of footprint instead of 155 MB.
- **Warming.** The server and each lane prepared their latest checkout's context every minute while idle. Each preparation recorded a `context.quality.prepared` event. This repository's append-only store gained 144 to 217 of them an hour on 2026-12-03, against 1 to 5 an hour from prompts with evidence.

## Decision

- **A cached base is written once every read finished in time.** It no longer needs owner rules, which knowledge delivery brings to each session. A base missing a read still waits five minutes before the next attempt.
- **Abandoned base reads are waited for, up to five seconds.** They only read the knowledge policy and the store's current workstream. Waiting keeps that process busy a little longer, and a lane takes the hooks that arrive meanwhile. Exiting replaced the server and both lanes with cold processes, which then warmed up to four checkouts beside the next hooks. Reads still running after five seconds end the process, as before.
- **A lane warms nothing.** The server keeps the checkouts it served warm. A lane only takes overflow and retires after five unused minutes, so warming it every minute cost CPU and held it at its highest memory.
- **Warming records nothing.** Its quality observation is no longer recorded. A prompt's still is.
- **Each overrun exit names its cause.** Before it exits with code 75, the server or lane writes one line to the follower's log: `{"at": <time>, "contextServerExit": {"lane": <n>, "reason": <reason>, "kind": <hook kind>}}`. The reason is `overran` (past half the hook budget), `undrained` (stage work still running after the drain wait), `left_running` (the work after the drain left reads running), `failed` (the hook threw), or `run_limit` (no answer within the run limit). The line holds no path, session, or prompt. This is the follow-up ADR-0677 recorded.
- **The hook runtime is ASCII.** The build escapes every character above ASCII, including those esbuild leaves in regular expression literals, and fails on any byte above `0x7f`.

### Rejected alternatives

- **Fewer lanes.** Lane 3 served 16 of 1,081 hooks in 35 minutes, but lanes already stop after five unused minutes. Their count follows ADR-0677's load model, which this decision does not change.
- **Owner rules back in the cached base.** Knowledge delivery brings each rule once per session, before the read or action it covers. A base that repeated them would be the only path that still packs rules into a prompt.
- **Never exiting after an abandoned read.** A read still running after five seconds may hold a store handle while the next hook applies another session's values. Exiting stays the only way to drop it.

## Consequences

- Periodic warming runs in one process instead of three, and writes no event.
- Each process loads about 23 MB less: 155 MB against 132 MB of footprint for the built runtime, measured three times each.
- Prompts leave a cached base again, and the launcher prints it for a prompt the server cannot take.
- A process may stay busy up to five seconds longer after a slow base read.
- The runtime grows from 8,086,630 to 8,102,153 bytes, still below its 8 MiB limit.
- The overrun exit stays. Bounded follow-up: once the log lines name the causes on the Mac, decide whether a hook that drained completely after half the budget still needs to exit.

## Verification

- `apps/cli/test/terminal-cached-base.test.ts`: a base prepared from a real repository is written. This failed before the change, which waited for an owner-rule line. Abandoned reads that end within the wait settle, and reads that do not still exit.
- `apps/cli/test/terminal-context-server.test.ts`: each overrun names its reason and the hook's kind.
- `apps/cli/test/terminal-instruction-context.test.ts`: a preparation with recording off adds no quality event, and a prompt's adds one.
- The runtime build fails on a non-ASCII byte.
- On the Mac after release: the three processes' footprint, warm quality events per hour, and the `contextServerExit` lines in the follower's log.
