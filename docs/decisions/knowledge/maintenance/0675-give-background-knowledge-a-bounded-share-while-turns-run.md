# ADR-0675: Give background knowledge a bounded share while turns run

Status: `accepted`
Decision date: 2026-11-29
Amends: the foreground admission rule of [background convergence admission](../../../specs/background-knowledge-convergence/runtime/discovery-and-progress/execution-and-admission/admission.md), [ADR-0633](../../execution/providers/hooks/0633-record-a-linked-worktree-in-its-registered-repository.md) (convergence status and the Stop's declaration check in a linked worktree)
Amended by: [ADR-0733](../store/0733-place-a-new-owner-rule-outside-the-foreground-share.md), ADR-0810
Amended by: [ADR-0745](../store/turn-judgment/0745-judge-unchecked-turns-while-turns-run.md)
Amended by: [ADR-0738](../store/turn-judgment/0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md)
Amended by: [ADR-0755](admission/0755-keep-a-captures-assessment-across-a-deferred-cross-check-and-alternate-the-foreground-share.md), [ADR-0973](../store/agent-memory/0973-check-agents-memory-against-the-owner-rules-beside-the-cycles.md)
Amended by: [ADR-0769](../store/0769-place-an-owner-rules-enforcement-outside-the-foreground-share.md) (a rule text's first enforcement proposal and check run outside the share)
Amended by: [ADR-1065](../documents/links/1065-compare-decision-records-beside-the-cycles.md)
Related: [ADR-0669](../../execution/providers/hooks/0669-keep-turn-evidence-for-cached-base-and-stop-less-turns.md) (open-turn markers), [ADR-0587](../../distribution/0587-abandon-a-background-provider-call-for-a-waiting-upgrade.md), owner rule `rule_304aa2496fe08f7935fb1c8c` (replaced by `rule_93b79e19827b42f069c5eaee`)

## Context

The owner's rule asks for automatic knowledge maintenance "without interrupting the owner's development workflow". Since the convergence release, the resident has honored it by deferring every background provider call while foreground work is pending. Foreground work meant any leased developer assignment with an unexpired lease (`hasCurrentForegroundLease`).

On 2026-11-29 that predicate stopped all background knowledge on the Mac:

- The Mac owned the convergence lease, and its resident was healthy. It made no provider call all day.
- Every ADE conversation holds its assignment lease between turns. With any conversation open, provider admission returned nothing. The knowledge host log held 566 `knowledge_capacity_unavailable` cycle results, and 901 normalization jobs were queued. Another repository on the host, `axli`, waited the same way.

A lease says an agent may work, not that it is working. Each prompt writes an open-turn marker, and its Stop removes it (ADR-0669). A marker alone is not enough, though. At 09:05Z the canonical checkout held six markers. Three had transcripts written within the last 10 seconds. The other three had been silent for 28 to 55 minutes: turns that ended without a Stop, or that waited for their owner.

A second gap made the team see a stop that did not exist. Since ADR-0633, a linked worktree records into its repository, but two readers still used the worktree:

- `lervo knowledge convergence status` and `inspect`, run in an ADE workspace, read the worktree's resident health. Only the repository's checkout runs a resident, so they reported `knowledge_resident_absent`.
- The Stop's turn-declaration check read the worktree's resident health too. The prompt read the repository's and said no declaration was owed, but Stop marked the same turn `lifecycleStatus: action_required`.

## Decision

### 1. A running turn is foreground work; a lease is not

The resident reads the repository's open-turn markers without changing them. A marker counts as a running turn when both of these hold:

- it is younger than the six-hour marker expiry of ADR-0669;
- its transcript, or a file its provider writes beside it while a turn runs, was written within the last 10 minutes. A marker without a transcript path is dated by its prompt.

A Claude turn that delegates to a subagent writes the subagent's messages to `<session>/subagents/` beside the session's transcript, and the main transcript stays still for as long as the subagent works. Those turns use the most quota, so they must count as running. Each provider adapter names these directories through `TranscriptActivityStrategy` in `@lervo/adapter-contract`: Claude names the session's `subagents` directory, and Codex names none. The resident reads only modification times there, at most 4,096 entries per directory. The directory belongs to the session and keeps two files per subagent, and sessions on the Mac held up to 652 entries. Past the bound, the directory's own modification time stands in, because it moves whenever a new subagent file is created. A directory it cannot read counts as activity.

Ten minutes is the activity window because a provider writes its transcript at every message and tool result, and one tool call is bounded near ten minutes (Claude Code's longest shell timeout). A turn that wrote nothing for longer ended without a Stop or is waiting for its owner.

- Assignment leases no longer defer anything. The three lease-based fallbacks (provider resolution, legacy normalization, and the explicit provider probe) use the same running-turn probe as the worker.
- Unreadable markers count as foreground work: more than 128 entries, a malformed entry, or an unsafe directory cannot rule out a running turn. The share in point 2 still admits calls then, so a broken marker directory slows knowledge but cannot stop it.
- Markers belong to the repository (ADR-0633), so a turn in any of its worktrees counts. A turn in another repository does not, as before. The share is therefore bounded per repository's turns, not per provider account: a team turn in one repository leaves another repository's resident in idle mode on the same account. That is no worse than the lease probe it replaces; see Consequences.
- The marker contract (`OpenTerminalTurn`, its validator, directory, and bounds) now lives in the runtime package beside the reader. The CLI module that writes markers keeps an identical copy until it imports this one; see Consequences.

### 2. The foreground share

While a turn runs, host admission still admits a background call when both of these hold:

- no other background call is in flight on the host;
- the host granted no share call in the last 15 minutes.

So the share admits at most four calls an hour, one at a time. Everything else in admission applies unchanged: provider pauses, delegated budgets, the per-repository slot, oldest-waiter fairness, upgrade preemption, and the ten-minute admission expiry. Without a running turn, the two-call limit applies as before, and a call already running when a turn starts is never preempted.

Why these numbers:

- **One at a time.** A background call is one provider CLI process. Admitting one bounds what a working session competes with to one extra process and one extra stream to the same provider account.
- **One per 15 minutes.** The share then keeps one extra process beside the team for at most four call durations an hour. No call holds admission past its ten-minute expiry, and the measured calls in point 6 took seconds.
- **Progress.** Four calls an hour over an eight-hour working day are at least 32 calls with conversations open, instead of none. Time without a running turn runs at the ordinary rate.

A call the share refuses fails with the new reason code `knowledge_foreground_yield` (point 4). Stage dependencies and change review ask the same predicate (`providerAdmissionHolds`) before they try, so a stage whose call would be refused waits for the share instead of recording another failure. Practice learning and artifact retention do not take the share. They still yield to every running turn, because neither keeps documents current.

### 3. A linked worktree reads its repository's resident

`lervo knowledge convergence status` and `inspect` resolve the command roots of ADR-0633 and read the evidence root: the repository's resident health, maintenance observation, and store. The Stop's turn-declaration check reads the same root, so the prompt and its Stop agree on whether a declaration is owed.

### 4. New state, and what stays the same

- **`foreground_share`**, a table in the host-private `~/.lervo/state/knowledge-provider-admission/admission.sqlite` (mode 0600 in a 0700 directory).
  - Fields: `slot` (always 1), `granted_at` (epoch milliseconds of the latest share grant), and `repository_hash` (the SHA-256 of the granted repository's resolved root path).
  - It holds one row, so nothing accumulates.
  - Privacy: no path, prompt, transcript, or content; the repository appears only as the digest the `requests` table already stores.
  - Failure meaning: an absent table or row means the share is open. An older read-only store without the table reads as open, and only the admission authority creates it. A grant dated more than one interval ahead can only follow a clock step back, so it is ignored rather than starving the share. An unusable admission database keeps its existing `knowledge_authority_unavailable` failure.
- **Admission mode** `idle` or `foreground_share`. It enters the admission observation hash with that call's maximum, so a stage observation's admission digest differs by mode. It adds no event field.
- **`foregroundShareNextAt`** in the provider admission state: null while the share admits a call, otherwise the time it next will.
- **Reason code `knowledge_foreground_yield`.** Until this decision, a foreground yield and every capacity refusal shared `knowledge_capacity_unavailable`, so a stalled host could not tell team work from a full host, and nothing in the record kept a yield apart from a provider failure.
  - Meaning: a background provider call was not started because a foreground turn runs and the foreground share is spent or another background call holds it. Nothing was spent: no provider call, no delegated budget, no attempt.
  - Where it appears: thrown by provider admission as a `KnowledgeConvergenceRuntimeError` code. A convergence stage records it as `failureCode` with state `waiting_authority`, freshness and owner-turn capture report it as their `deferred` reason, and practice maps it to its existing resumable wait.
  - Fields: none beyond the code. `foregroundShareNextAt` in the admission state says when the share opens again.
  - Privacy: a closed code; no path, prompt, or content.
  - Failure meaning: a wait, never a failure. The stage stays due and retries when the turn ends or the share opens, within 15 minutes. A freshness cross-check stays pending without counting a deferral. The code never reaches owner eligibility.
- **`knowledge_capacity_unavailable` keeps its other causes:** a full host, a busy repository slot, a full request table, host cache lock contention, and upgrade preemption.
- **No new event.** `foreground_pending` keeps its practice meaning, now "a foreground turn runs".

### 5. Only an observed provider pause can cost a host its lease

Owner eligibility (ADR-0466 with its later amendments) reads one input about providers: the provider CLI projection. It makes a host `ineligible` for an hour when that projection records no delegated provider as admitted. This decision fixes what may write that:

- A probe that observes a native quota or authentication failure raises `knowledge_provider_paused`, creates the `provider_pauses` row, and records the provider as not admitted. Only such an observed pause can make a host give up the lease.
- A foreground yield and a capacity refusal rethrow out of provider resolution before the projection is written. Team work therefore never makes a host yield the convergence lease, and two hosts never trade it because their teams are working.

An authentication pause still counts as observed here, as before: a logged-out CLI cannot do the work, and that host should yield. Narrowing eligibility to quota alone would keep a logged-out owner holding the lease, so this decision leaves it unchanged.

### 6. Evidence that foreground work does not slow down

A background call running beside a turn did not raise its `UserPromptSubmit` or `Stop` stage totals in a controlled run on the Mac. The Evidence section records the method, the numbers, and their limits.

### 7. Provider quota the share can take

The share spends the same delegated budget as any background call. It adds no budget, and it cannot spend more than four calls an hour per host while turns run.

- Measured background calls on this host (7 freshness, 3 owner-turn capture) used 10,200 to 19,710 input tokens and 297 to 1,037 output tokens each, median about 12,000 in and 450 out. At four calls an hour, that is about 50,000 tokens an hour during working time.
- The worst case is bounded by the review context bound of ADR-0659 (1 MiB, about 260,000 tokens) per call, so at most about one million input tokens an hour. Measured calls stayed about twenty times below that.
- **The share draws on the same provider usage limit as the team's own turns.** Background calls run the owner's installed CLI under the same account, so every share call spends from the limit the team works against. The ceiling on that draw while turns run is four calls an hour per host: typically about 50,000 tokens an hour, at most about one million. When the provider reports its limit reached, the quota pause stops the share with every other background call, as before.

## Evidence

[Background knowledge beside running turns](../../../evidence/quality/background-knowledge-foreground-share.md) records the method, the numbers, and their limits. In 60 measured turns on the Mac, a background call running for the whole turn left `UserPromptSubmit` at p50 621 ms against 700 ms without one, and `Stop` at 455 ms against 509 ms. A sample of real team turns was too small to support a conclusion.

## Consequences

- With conversations open but idle, background knowledge runs at the ordinary rate. During a long working stretch it still makes at least four calls an hour.
- A tool call that runs longer than ten minutes without a transcript write makes its turn look idle, so up to two background calls may run beside it. They wait on the provider; the turn waits on its tool.
- Stale open-turn markers stop deferring knowledge ten minutes after their last transcript write, not six hours after their prompt.
- In a session whose `subagents/` directory holds more entries than the bound, the directory's modification time stands in for its files. An existing subagent that keeps writing its transcript does not move that time, so while only that subagent works, its turn looks idle after ten minutes. A new subagent file moves it again.
- Follow-up: account-wide accounting. A host running residents for several repositories could read every registered repository's markers, so one team turn limits all of them. Verification: a turn in one registered repository makes another repository's admission take only the share.
- Follow-up: the CLI's `terminal-open-turns.ts` keeps its own copy of the marker validator, because another conversation held that path when this landed. It should import the runtime contract, verified by the existing open-turn and settlement tests.

## Verification

- `foreground-admission.test.ts`: a marker whose transcript moved within the window runs, and so does one whose transcript is still while a subagent transcript beside it moves; a session with more subagent files than the bound is dated by its directory, so it runs after a new subagent file and stays idle when its files and directory are old; one silent past the window, one without a transcript dated past the window, and an expired one do not; no marker directory means no foreground work; a malformed entry, a foreign file, and a symlinked directory count as foreground work; reading removes or rewrites no marker.
- `foreground-share.test.ts`: the share opens one interval after the latest grant, ignores a grant beyond one interval ahead, and the hold predicate refuses exactly what admission would refuse.
- `provider-admission.test.ts`: a running turn gets one call, then `knowledge_foreground_yield` until 15 minutes pass and no other call is in flight; an idle repository still gets the ordinary second slot beside a share call; a paused provider refuses a share call with `knowledge_provider_paused` and leaves the share open; a full host without a running turn is capacity, not a yield.
- `provider-cli-admission.test.ts`: a probe that yields to foreground work leaves no provider CLI projection, so owner eligibility cannot change; a probe that observes a quota failure records the provider as not admitted.
- `transcript-activity.test.ts` in each adapter passes the common contract in `@lervo/adapter-contract`.
- `terminal-linked-worktree.test.ts`: with a healthy resident in the repository, `lervo knowledge convergence status` run in the worktree reports `healthy`, and the worktree turn's Stop records `lifecycleStatus: current`. Without the fix, the same test reports `not_running` and `action_required`.
