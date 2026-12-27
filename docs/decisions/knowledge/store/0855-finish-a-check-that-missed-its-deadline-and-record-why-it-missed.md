# ADR-0855: Finish a check that missed its deadline, and record why it missed

Status: `accepted`
Decision date: 2026-12-19
Amends: [knowledge delivery](../../../specifications/knowledge/knowledge-store/delivery.md#enforcement-points) (what a `failed_open` action check records, and what a late check does), [ADR-0687](0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md) (an AI session is refused when Lervo cannot identify it or no check will finish for its action, not only recorded; a person's commit is still not held)
Amended by: [ADR-0857](../../execution/verification/0857-load-the-terminal-runtimes-validators-from-members-beside-it.md). The terminal hook runtime bound is 8 MiB again.
Related: ADR-0853 (pull request #1906), [ADR-0852](0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md), [knowledge store events](../../../specifications/knowledge/knowledge-store/events.md), owner rule `rule_71ba2fb394f82b0827829cd2`, pli_4df4e079d1427540d07776ac

## Context

Owner rule `rule_71ba2fb394f82b0827829cd2` says that Lervo never silently passes a check it could not finish. It completes the check, in process or later, or refuses with a visible reason, and it records the miss where the owner and agents can see it.

ADR-0853 counted 220 of 1,702 `knowledge.action.checked` records from 2026-12-18T00:00Z to 2026-12-19T11:15:05Z as `failed_open`, 12.9%. A copy of the store, read on 2026-12-19, shows what those records are:

- **Records are not actions.** An agent's commit or push is checked twice: by the pre-tool hook (`provider_hook`) and by the Git hook (`git_hook`). 198 of the 220 came from the Git hook. For 175 of these, the pre-tool hook had checked and allowed the same action in the same checkout within 30 seconds. Grouping the records into actions gives 1,137 actions. No check finished for 65 of them (5.7%).
- **The rate fell with later builds.** No check finished for 12 of 482 actions from 2026-12-18T18:00Z until 0.102.14 was installed at 2026-12-19T09:33Z (2.5%), and for 2 of 101 actions in the three hours after that (2.0%).
- **A late check is thrown away.** The Git hook stops the gate after 2 seconds. A pre-tool hook past its 3-second budget does not record the check it still finishes. In both cases the result exists or would soon exist, and Lervo discards it.
- **A decided check can be recorded twice.** The Git hook stops the gate even after the gate recorded its check, because the commit gate's freshness notice runs after the record. 22 of the 198 Git hook records followed a Git hook `allowed` record for the same action within 10 seconds. The specification accepts this: "A gate stopped after it recorded its check adds a `failed_open` record for the same action."
- **No cause is recorded.** A Git hook marker line reads `<action> git_hook <time>`. A missing `lervo`, a gate that failed, and a gate the watchdog stopped all write the same line. A pre-tool hook that failed and one that ran out of time also record the same thing.
- **Nothing reads the records.** No report, health line, or attention entry counts `failed_open`. The miss is in the store, and nobody sees it.

On a copy of the store, the installed gate took 390 to 716 ms for a push in a real checkout while the host's load average was 21.9. That is well inside the 2 seconds. What made the 65 checks miss is `unknown`, because nothing recorded it.

## Decision

1. **Every `failed_open` names its cause.** From event schema 29, `knowledge.action.checked` with `outcome: failed_open` carries `failedOpenCause`:
   - `deadline`: the hook stopped waiting for the check.
   - `lervo_missing`: the Git hook found no `lervo` command.
   - `gate_failed`: the Git hook could not start the gate, or the gate exited with a status that is neither "run" nor "hold".
   - `check_failed`: the check threw an error before it decided.
   - `session_unreadable`: the launch records that name the session's agent did not read. In time, the action is refused (section 7).

   A record written below schema 29 has no cause. A reader counts its cause as `unknown`. The marker line gains the cause, then the check's ID, then a late check's result when its event could not be written: `<action> <point> <time> <cause> [<check ID> [<late outcome>]]`. A line without a cause reads as cause `unknown`.

2. **A check that missed its deadline finishes and records its result.** The result is `lateOutcome` (`allowed` or `held`), recorded on a `failed_open` record with cause `deadline`. The action has run, so a late `held` never holds anything, and the session is not marked as told. The session's next action at the pre-tool hook is checked again and held there, with the rule quoted, until the session acknowledges. So a break found late goes back to the agent at its next act, not as an approval gate.
   - **Git hook.** At 2 seconds the hook stops waiting, whatever the gate is doing, and never stops the gate. The gate and the watchdog each try to create one claim link per check, under the checkout's Git directory (`git rev-parse --git-path lervo/checks`). Creating a symbolic link is atomic, so exactly one side decides. The gate creates its link as soon as it has decided, and the link's target is the decision, `allowed` or `held`. A held decision writes its reason to the gate's output before the link names it. The hook acts on the decision the link names, not on the gate's exit status. It waits for the gate to exit, but never past 2 seconds, so a gate that decided in time but is still recording or checking freshness keeps the action waiting at most until then, and its decision stands. If the watchdog creates the link first (`deadline`), the hook lets the action run and appends a marker line with cause `deadline` and the check's ID. The gate then finds the link taken, shows no reason, and records its late result with the same check ID.
   - **Pre-tool hook.** The abort signal of the hook's deadline decides. A check that finishes after the signal fired records its late result, with the check ID of the call's `deadline` record.
     The signal fires only while the thread is free, and a synchronous SQLite write that waits for another writer blocks it. So each store write of this hook waits at most 250 ms, not the store's 5 seconds. Added on 2026-12-27 (pli_83a2b744f5e65ecae256eac4): with the store held, the hook had taken 10.6 seconds, thrown away a refusal it had decided, and recorded one check at least three times.

3. **One action, one check ID.** Each check carries `checkId`. In the Git hook, the check ID is the name of the gate's temporary output file. In the pre-tool hook, it is the SHA-256 of the provider session, the tool use, and the action. A reader counts one action per check ID. A check ID with a late record has finished late: one with a `lateOutcome`, or one whose launch records did not read, recorded with cause `session_unreadable`. A check ID with only a `deadline` record never finished. A late record the store cannot take goes to the failed-open marker with its `lateOutcome`, so the next replay records it.

4. **A decided check is never stopped.** The watchdog stops only the hook's wait, never the gate. A gate that took the claim therefore records once and never adds a second record. A decision the gate published stands even when its record fails; the gate says so on its output with `knowledge_gate_unrecorded`. The same holds at the pre-tool hook: the record is kept in the checkout's Git directory, or the answer says that it is not. Its freshness notice keeps its own bound: 1.5 seconds into the gate's process, as [change-time checks](../../../specifications/knowledge/document-freshness/change-time-checks.md#commit-gate) set.

5. **Leftovers are bounded.** The gate settles the claim on every path, including a store that is not active and launch records that do not read. The hook removes a claim link the gate created once it has read the decision, and it removes the gate's output and status files. A gate that finds the `deadline` link learns that it is late, removes the link at once, and then records its late result; if that record fails, the hook's marker line still holds the miss. The next replay in the checkout removes any claim link older than 10 minutes. A gate still running at that age counts as never finished. A late gate records once and exits.

6. **The miss is counted where people look.** ADR-0853's rule report counts actions, not records, by `checkId`, and pairs the Git hook and pre-tool hook checks of one action. Per agent and day, it shows how many actions no check finished in time, by cause, and how many of those finished late as `allowed` or `held`. Schema 29 makes this report possible. The report counts an action once its day's end plus the 10-minute pair window has passed, so a check that finishes late is counted with its action, and it reads only the events after the last one an earlier report read. The knowledge store specification states the pairing and the counts.

7. **An AI session that cannot be identified is refused, not let run.** Added on 2026-12-27 (pli_583a3d6e9ff79a0b82178814). When the launch records that name the session's agent do not read, no check can finish: nobody knows whose acknowledgement to compare. Before this, the commit, push, or merge ran, only a record said so, and nothing was shown at the act. Now the pre-tool hook and the Git hook's gate refuse it with `knowledge_gate_session_unreadable`, the reason, and the next step, and record the miss with cause `session_unreadable`. A check that is already late refuses nothing and records its result as section 2 says.
   - **Why refuse and not finish later.** A later check would need the agent that the records do not name. By the time they read again, the action has run and the session may have acknowledged since, as in the rejected replay below.
   - **Why this does not make the gate an admission gate on a person.** Only a provider session's call or command reads the launch records. A person's own terminal names no provider session, so its commit runs. Section 8 says what a missing `lervo`, a failed gate, and a missed deadline do.
   - **What it costs.** An agent cannot commit, push, or merge until the file reads again, which the next launch brings about, or, when only its own record is damaged, until its session is started again. A Claude or Codex session a person started without Lervo is refused too while the file does not read. In the store of this repository, 0 of 24,998 checks from 2026-12-02T08:00Z to 2026-12-27T02:39Z name this cause. For 1,021 `failed_open` records without a cause, it is `unknown`.

8. **No action passes a missing or failed check in silence.** Added on 2026-12-27 (pli_c813cb66c1af453b9b02ef64). Before this, the Git hook let the commit or push run for these causes and said nothing, or, for `check_failed`, said that it ran unchecked.
   - **Refused:** `lervo_missing`, `gate_failed`, and `check_failed`. No process is left that would finish the check, so the rule leaves only refusing. An AI session sees a code, the reason, and the next step.
   - **Told, and let run:** `deadline`. The check goes on and records its result (section 2). Refusing would make a busy computer stop commits whose checks then come out as allowed.
   - **Also told and let run:** `check_failed` in a checkout without a Lervo project, such as a branch from before the repository had one. Worktrees share the hook, so it runs there too. No rule is kept there to check against, the line says so, and a refusal would never end.
   - **For a person, the hook finishes the check itself.** The rule check holds only an AI session. The hook and the gate tell one from a person by the same variables, defined once, so the answer needs neither `lervo` nor the rules: the action runs. The line gives the code, that answer, and the next step. It also says when nobody looked for the documents a commit makes suspect, and that the resident check does so once the commit is on the main checkout's branch. That check compares revisions, so the marker needs to name no commit.
   - **What it costs.** Of 11,062 Git hook records from 2026-12-02T08:04Z to 2026-12-27T08:10Z, 4 name `check_failed`, 0 name `lervo_missing`, and 0 name `gate_failed`. The cause of 723 more is `unknown`, as they are from before schema 29. Where Lervo is broken, an agent cannot commit until it is repaired.

## Rejected alternatives

- **Refuse at the deadline too.** In the same records, 199 of the 201 checks that finished late came out as allowed. Each would have been a refused commit, and the retry would meet the same busy computer.
- **Compare an unidentified session's acknowledgement by its session ID alone.** The provider names the session, so its digest could be compared without the agent. The record would then need an actor the schema does not have, a command that names two nested sessions would have to choose one without knowing which is the agent's, and `lervo knowledge ack` needs the agent. That is much machinery for a case the store has not recorded.
- **A longer Git hook watchdog.** A longer watchdog makes every commit wait longer, and a check that takes longer still runs unchecked.
- **Repeat the check at the next replay.** A replay runs later and compares the session as it is then. A session that acknowledged in the meantime would read as checked, but it was not checked at the act.
- **Let the gate stop itself at a deadline.** The gate reads the store with synchronous SQLite calls. A busy store blocks the gate's own timers, so only a separate process can keep the deadline.

## Consequences

- From schema 29, every `failed_open` record says why the check missed. Until a repository's writer selects 29, its records keep the pre-29 form.
- An AI session's commit, push, or merge is refused while its launch records do not read. Its commit or push is refused when Lervo is missing or its check fails. No action waits longer than before. The Git hook still stops waiting after 2 seconds, and the pre-tool hook after its budget.
- The terminal hook runtime grows by about 8 KB with this change and the selected canon check of pull request #1905. Main's `dist/terminal-hook.js` was already within 1 KB of its 8 MiB bound, because the one-file runtime carries the complete schema validator map, about 5.9 MB of 8.4 MB. The bound is 8 MiB plus 256 KiB until the runtime carries only the validators it uses. Then it returns to 8 MiB, tracked as pli_b3eb00b88070edd7a7197b3f; [ADR-0857](../../execution/verification/0857-load-the-terminal-runtimes-validators-from-members-beside-it.md) did so. The bound is defined once in `@lervo/runtime-security`, which the runtime store and the release manifest both read; before, the release manifest kept its own 8 MiB and refused the larger runtime (Bora, #1912).
- A tool hook that finds the store held for more than 250 ms gives its rules without a delivery record and says `knowledge_delivery_unrecorded`. Delivery counts can then be low. Checks are not lost this way, because the marker keeps them.
- A late gate runs past the hook. It finishes one check and exits. It does no other work, so it does not compete with foreground work for longer than the check takes.

## Completion

On the installed build, measured over the same window as ADR-0853:

- Count the actions for which no check finished in time, as a share of all actions. Use 65 of 1,137 as the baseline.
- Name the cause of each such action. A record from before schema 29 counts as `unknown`.
- Count how many of those actions finished late, how many of them as `held`, and how many never finished.
- Count actions that have both a recorded `allowed` or `held` check and a `failed_open` record at the same point. This should be zero.
