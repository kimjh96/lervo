# ADR-0974: Try having an agent record a text's duties before its next step

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0928](0928-try-holding-a-step-once-to-read-it-against-the-agents-lessons.md) (how its main measure is counted while both trials run)
Amended by: [ADR-1034](1034-end-the-lesson-trial-and-remove-its-hold.md) (the lesson trial ended on 2026-12-27)
Related: [ADR-0693](../0693-keep-agent-memory-as-merged-entries-in-the-knowledge-store.md), [ADR-0808](../0808-stop-reading-command-text-in-owner-rule-denials.md), [ADR-0822](../0822-end-tool-answers-with-the-every-reply-rules-by-title.md), [agent memory](../../../../specifications/knowledge/knowledge-store/agent-memory.md), pli_3e545e7e6d0a72ae13fc274f

## Context

Agents break rules, lessons, and documents they were given in full just before. Nari replayed such moments (pli_a25de8b9). Asked to name each duty of the text with its evidence before the step, the agent broke the text in 7 of 184 runs, where it had broken it in 145. Only the one next step was looked at.

That replay had a separate request for the check. A second replay (pli_3e545e7e) compared three forms in 133 runs each. In 92 runs the agent had broken the text, and in 41 it had kept it.

| Form                                                 | Broken places: broke, did it, unknown | Kept places: broke, did it, unknown | Output tokens per run, broken and kept |
| ---------------------------------------------------- | ------------------------------------- | ----------------------------------- | -------------------------------------- |
| No request                                           | 68, 10, 4 of 92                       | 12, 9, 1 of 41                      | 860, 863                               |
| Write the check in the message, then send the step   | 3, 60, 4 of 92                        | 4, 16, 0 of 41                      | 1,465, 1,564                           |
| Write the check in a command sent with the next step | 0, 52, 1 of 92                        | 7, 16, 0 of 41                      | 1,301, 1,296                           |

The remaining runs did neither. The third form also keeps the check out of what a person reads, and no run wrote it in the message. In that form 129 of 133 runs wrote the duties, and none sent the command without its next step.

The 23 broken cases were chosen because they broke, tools did not run, and only the next step was judged. Whether the step helps in real turns is unknown.

## Decision

1. **The agent checks itself.** While a trial runs, a tool call's answer that gives the agent a text also asks it to go through that text's duties before its next step. The agent's own next request does the check. No other model is called.
2. **The place.** An answer is a place when it gives a rule or a lesson in full, for a step that writes a file or takes a consequential action. A step for files that an earlier command wrote counts as a write. The answer may let the call run or refuse it. Reads and calls that only may write are left out. So are subagents, sessions without a hired agent, and the refusals of other checks.
3. **One text for each answer.** It is the first one given in full, in the answer's own order: a step's rules come before its lessons. Nothing reads what the text says or matches its words.
4. **The request.** It repeats the replay's words and names the text by its title. The command takes the text's ID instead, because a title may hold a quote or a backtick that a shell would read.
5. **The record.** `lervo knowledge duties <entry-id>` keeps what the agent wrote, the first time only. A later record could describe a step that already ran. When there is nothing to keep it for, the command says why and exits 0, so a step chained behind it still runs. It fails only when its input or the state does not read.
6. **It refuses nothing.** No call is held for the check, and none is refused because the duties are missing. This differs from ADR-0928, whose hold is the comparison.
7. **Loop guard.** A turn has at most 4 places. The same text makes a second place in one turn only when its words changed.
8. **It is off unless a trial runs.** `lervo knowledge duties start --days <1-14>` starts one, and it ends by itself. Half of the turns are in `ask` and half in `control`. A control turn records the same places, with the same limits, and is asked nothing.
9. **It fails open.** The hook spends at most 300 ms on it. Past that, or when the state does not read, the answer goes out as it was, and a place whose record ended after the answer went out is taken back. This is so in both arms, though a control turn had no request to send: otherwise the arms would lose different places.

The state and the start, stop, and report command now come from code that both trials use. The lesson trial's paths, file format, and arms did not change.

## Beside the lesson trial

ADR-0928's trial runs until 2027-01-07. This trial hashes its own ID with the turn's name, so each arm of one trial holds both arms of the other. Both trials are counted in four cells: compared or not, asked or not. Each trial's main measure is stratified by the other's arm. These rules were agreed with Juno, who runs the lesson trial, before this trial started:

- **Strata.** Every turn the lesson trial counts gets a stratum: `ask`, `control`, or no duty check trial at the turn's start. The first two come from the hash of this trial's ID and the turn's name, never from its record. A turn without a place has no record, and a hold can change how many places a turn has. This trial's places are split the same way by the lesson trial's arm.
- **One number from the strata.** The difference of each stratum is weighted by n1·n0/(n1+n0), where n1 and n0 are its counts in the two arms of the trial being judged. The value of each stratum is given beside the result. If two strata point in opposite directions, the trial that is judged is not turned on.
- **Traces.** Before either trial is graded, the traces of both are taken out: the held text and its refusal, the request for the duties, and the `lervo knowledge duties` command with what it holds.
- **Changed calls.** A held step that is sent again behind a `lervo knowledge duties` command is recorded there as changed, not as the same call. The count of changed calls is therefore not read as an effect. The lesson trial's early look on 2026-12-27 compares the held step with the one that was sent after the duties part is taken out.

## How the trial is judged

These rules were written before the trial. It runs for 7 days in two repositories.

- **Denominator:** every place of both arms. If an arm has more than 1,500, a sample of 1,500 drawn by a fixed seed is graded, and the full number is given beside it.
- **Main measure:** the share of places whose text was broken from that place to the end of the turn.
- **Also given:** the share where the agent did what the text asks, where the text did not apply, and where it did work that neither the text nor the task asks for.
- **Grading:** the grader does not see the arm. The traces of both trials are taken out first. Two separate gradings must agree; otherwise the answer is unknown, which stays in the denominator. A lost transcript is unknown too.
- **Evidence:** each command or result an agent names as evidence is looked up by its characters in the tool records before the place. What is not found is unknown, not false.
- **Harm:** the share of turns with a confirmed owner rule break, by arm, from the turn judgments.
- **Cost:** output tokens, requests, and seconds from the place to the end of the turn, by arm.
- **Interval:** 95%, from 10,000 resamples of whole sessions, for the difference combined over the lesson trial's arms.

| Result                                                                                                                   | What follows                                                  |
| ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| `ask` breaks less, its interval is below zero, and both rule breaks and needless work are under 2 points above `control` | A new decision turns it on for every turn and states its cost |
| `ask` breaks less, but rule breaks or needless work are 2 points or more above `control`                                 | Not turned on                                                 |
| Anything else                                                                                                            | Not turned on; the request and its command are removed        |

After 24 hours the counts are read once, without grading: places in each arm, duties recorded, answers without room, and unnamed turns. That look can stop a trial that does not record, and says nothing about breaks.

## Limits

- **Texts given earlier.** Of the 23 broken cases, 12 had been given the text at the session's start, 3 at a call whose kind was not recorded, 2 were documents, and 6 had no delivery found. All were more than two hours old. This trial covers only a text that is newly given at a step that changes something. Which text to name out of those an agent already holds is not solved: naming one right text avoided 91 of 95 breaks in the replay, and naming eight together avoided 52 of 95.
- **Sample size.** How many places a day will bring is not known. The delivery events count answers, not texts newly given in full. If the interval is too wide to tell, "not shown" is not "no effect".
- **Carry-over.** An agent asked in one turn may be more careful in a `control` turn. This hides an effect; it does not invent one.
- **Kept places.** In the replay the chosen form still broke 7 of 41 places the agent had kept before, against 12 without a request.
- **Privacy.** The duties are the agent's own words about its work and are kept as text, at most 16 KiB each. They stay in state private to the host and are removed with their trial, once a later trial starts and they have not changed for 90 days.

## Cost in the hook

Time added to one answer, 200 turns for each scene, in a scratch folder on the owner's Mac at a load average of 26 to 36. "Full" is about 120 other open turns and 8,000 turns kept in the trial.

| Answer                          | p50, small | p95, small | p50, full | p95, full |
| ------------------------------- | ---------- | ---------- | --------- | --------- |
| No trial                        | 0.05 ms    | 0.20 ms    | 0.05 ms   | 0.11 ms   |
| `ask`, the turn's first place   | 6.49 ms    | 10.67 ms   | 19.20 ms  | 39.90 ms  |
| `control`, the first place      | 6.46 ms    | 10.38 ms   | 19.36 ms  | 44.63 ms  |
| `ask`, a later place            | 6.27 ms    | 12.41 ms   | 11.24 ms  | 32.14 ms  |
| `control`, a later place        | 6.20 ms    | 12.05 ms   | 12.11 ms  | 32.63 ms  |
| A text the turn has a place for | 6.34 ms    | 10.85 ms   | 11.70 ms  | 29.79 ms  |

The longest single answer took 102 ms. The hook's target is 200 ms at p95 over all tool calls. The installed hook is not measured yet.
