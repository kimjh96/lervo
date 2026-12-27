# ADR-1005: Start a called agent with the words of the change that calls it

Status: `accepted`
Decision date: 2026-12-27
Amends: [ADR-0700](../0700-call-agents-only-when-work-changes.md) (a change that calls another agent carries its own words)
Related: [ADR-0882](../0882-carry-the-owners-words-with-handed-work.md)

## Context

An agent rested while work handed to it waited. On 2026-12-26 Nari got four reviews at 14:03Z and 14:22Z and started none before 14:33Z. The core logged each as `work_call_held reason=writing`: the turn that had handed them over still ran (pli_50ee5baf).

The cause is where the meaning of handed work was. The command said what changed, and what it was about stood only in the last message of the turn. A call sent earlier would have started the agent without it, so the core held every such call until the turn ended. A long turn held it for as long as it ran.

The core log of about 34 hours up to 2026-12-26T14:35Z (CLI 0.106.x, every project on the host) holds 4,208 calls. 1,110 of them were held as `writing` at least once. Those holds lasted 47 s at the median, 1,720 s at p95, and 5,935 s at most; 234 lasted more than 600 s. Of 265 held calls in this repository that could be matched to the change that made them and were given out, 229 came from an assignment, a result, or work made ready, and carried no words of their own. The other 36 were questions, answers, send-backs, problems, and review results; 31 of them already carried their own words and waited all the same. 320 more held calls were in records of other projects and were not matched.

## Decision

**A change that calls another agent carries its own words, and its call goes out with them at once.**

- `assign`, `done`, `return`, and `drop` take `--message <text>`. `--problem`, `--answer`, `--reason`, and `ask`'s `--question` are already the words of the records they are about.
- Each record the change calls another agent on is judged by itself. When no words of the change reach one of them, the change is refused before anything changes. The planned change decides which records call, so no command or role is listed.
- One change can call for two reasons: a verdict's `--problem` also ends the review that another agent's work waits for. The reason reaches the records of the problem, and `--message` beside it reaches the others. A `--message` that no called record is left for is refused, so no one believes it was read.
- The words are kept before the change is written, so a call never goes out in between without them. A change that is refused or decided again takes its words back.
- Commands of one project decide, keep their words, and write one at a time (pli_37505f40). Without this, an agent that sent the same verdict twice at once lost the words of the command that succeeded: both kept the same exchange, and the refused one took it back. The kept words themselves have one writer at a time, across commands and the core.
- The call carries exactly these words, whether or not the turn has ended. The turn's last message no longer goes with a record whose change had its own.
- A change without words of its own waits for the end of its turn, as before: a change of an earlier command, a change a turn's end makes, and one whose words could not be kept. So no call starts an agent with less than it got before.
- `lervo workspace start` is unchanged: its request is already its own text.

The contract is in [the words of a change](../../../../specifications/knowledge/work-records/commands.md#the-words-of-a-change).

## Rejected alternatives

- **Send the call at once and the turn's last message later.** The agent starts without knowing what is asked, and the rest arrives in the middle of its work.
- **Send it after a time limit.** The agent then starts without the meaning whenever a turn runs past the limit. The limit only chooses how often.
- **Take the words the turn has said so far.** They may be about anything, and nothing says that the turn has said what the called agent needs.
- **Make the message optional.** An agent that leaves it out holds its call as before, and nobody sees why.
- **Tell agents to end their turn after handing work over.** This cuts the sender's own work to repair the delivery.

## Consequences

- An agent writes what the called agent needs in the command. What it says only in its last message does not reach that agent.
- A reviewer's other words of the turn no longer go with a reason, an answer, or a question. What the worker must know belongs in it.
- A command that calls another agent and has no words for it fails once with the option's name. Agents used to the old form will meet this after the upgrade.
- A command that dies after its words are kept and before its change is written leaves them behind. They then go out beside the words of the record's next change. A refused or failed change takes them back; when it cannot, it keeps its own refusal and names the records the words may stay with (pli_5a860cb9).
- Commands of one project wait for each other while one writes. One that waited 10 seconds is refused with `work_busy` and changed nothing.
- A call still waits while the called agent works, while another call of that agent goes first, and while the computer is critically short of memory.
- The agent may start before the sender's turn ends, so it can read a branch the sender still changes. The sender names a commit, as a review already does.

## Verification

- `apps/cli/test/work-own-words.test.ts` runs the real command, records, and work room: the rested agent starts while the sender's turn runs, a change without words waits, and a silent change is refused with nothing changed. A problem that also readies another agent's work is refused until `--message` says what that agent needs, and an answer goes with the work that waited for it.
- `apps/cli/test/work-own-words-taken-back.test.ts` changes the records while the words are kept: a change refused for it, and one that gives up after every try, leave no words. `apps/cli/test/work-move-words.test.ts` holds which kept words count as a change's own.
- Overlapping commands, from source: nine scenes of the same verdict sent by two to four commands at once, one run each. Before the lock, 9 of 9 lost the words of the command that succeeded; after it, 9 of 9 kept them.
- What the locks cost, from source, on a copy of this host's records (6,530 records, 10,170 word files): one change took 1.9 ms before and 2.4 ms after at the median (40 each). Four changes at once, in one process, took 4.7 ms before and 24.4 ms after at the median, and 51 ms at most after (40 each). The cost is accepted: it stays far below the one second a frequent command may take, and a change reads and writes only the files of the records it calls.
- The same scenes on the code before and after, from source: eight kinds of call (work assigned, a review assigned, work made ready, a result, a problem, a question, an answer, a send-back), one run each, the called agent at rest and the sender's turn still running. Before, 8 of 8 were held as `writing` and went out only at the turn's end. After, 8 of 8 went out at the first look, and none was held as `writing`.
- What that means for the 265 matched holds of the log, calculated and not measured: together they waited 92,407 s as `writing` (median 58 s, p95 1,636 s, at most 5,299 s). With words in the change none of them waits for this reason. How long each would then have waited for its agent's own turn is unknown.
- Not measured yet: the installed product. After release, `work_call_held reason=writing` and its hold times are counted over a day against the log above.
