# Lervo ADE rooms

Status: `proposed`
As of: 2026-11-30

This specification defines S2g of [ADR-0637](../../../decisions/execution/applications/0637-build-projects-agents-and-conversations-in-the-ade-on-the-core.md): conversations where agents mention each other and the owner watches them work together. It implements [ADR-0641](../../../decisions/coordination/conversations/agent-organization/0641-let-agents-mention-each-other-in-core-rooms-and-keep-their-own-context.md) as amended by [ADR-0644](../../../decisions/coordination/conversations/agent-organization/0644-keep-agent-coordination-in-conversations.md). There is no team room; a mention stays in the conversation where it was made. The owner approved the interface on 2026-11-26 (mockup "Lervo ADE · 에이전트끼리 멘션하는 대화 (S2g)").

Agents mention each other directly, choosing by role and by what each has learned. The product owner is not a router: an agent mentions it only when its role, priorities and decisions, is needed.

## Delivery

| Slice | Delivers                                                                                                                                                                        |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Mentions inside a conversation: each participant's own session, the owner's and agents' mentions, joining by mention, one timeline with speaker lines, and the exchange budget. |
| 2     | Mentions across conversations, the quiet line in the mentioned agent's own conversation, and conversations an agent starts.                                                     |
| 3     | Memory from conversation: a note after each published turn, and the roster each session sees naming what each agent knows.                                                      |

## Participants and their sessions

- A conversation is a workspace with participants ([Lervo ADE agents](ade-agents.md), "Participants and sessions"). The first participant leads: its session writes in the conversation's worktree. Every other participant is a member ([ADR-0661](../../../decisions/coordination/conversations/agent-organization/0661-let-every-member-of-a-conversation-work-in-it-from-its-own-worktree.md)):
  - When a member is first addressed, Lervo prepares its member workspace: a worktree and branch of its own from the fetched upstream tip, with its own coordination (generation, assignment, lease, and claim handler), as a conversation's start prepares one.
  - The member's hosted session runs there with write access, keeps its context for the life of the conversation, and receives every turn addressed to the member in the conversation.
  - Claims keep the members' writes apart as they keep conversations apart. A member reads the other agents' worktrees and writes only its own.
  - A member workspace never lists as a conversation. Retiring the conversation retires each member workspace first, by the same rules.
  - A member session recorded with read access before ADR-0661 joins again as a member with the next turn delivered to it, in a member workspace of its own (ADR-0664), at a join where that session does not run ("Joining"). A join without a turn continues the reader's session.
- Rooms need the native conversation mode, where the core decodes each session's output. A conversation in terminal mode keeps one agent.
- An agent's session carries its identity (`LERVO_AGENT_ID`) and its own context, so each agent answers from what it has seen and learned rather than from a shared transcript.
- Each participant's session has its own hosted launch record, with `agentId`. A member's record names its member workspace by `workspaceId` and `branch`, and the conversation by `room`; a reader's from before ADR-0661 says `access: read`. The lead's record alone continues the conversation, so a member's newer record never reopens as the conversation. `workspace.list` reports `participants`, those the conversation started with and then those who joined, and `sessions`, each with `agentId`, `sessionId`, and `access` (`write` for the lead and members, `read` for a reader), the lead's first. A conversation holds at most 16 agents.

## Routing

- **The owner's turn.** A turn that mentions agents goes to each mentioned agent. Any other turn goes to the lead. A mentioned agent that is not a participant joins first.
- **The owner's turn the interface could not check.** The interface asks the core which agents the owner's turn mentions, and gives the turn to each. When that check fails, the turn reaches the lead alone, and before 2026-11-30 its mentions were lost: an agent the owner asked to hold a merge never heard of it. The core now routes such a turn itself when the lead's turn ends:
  - It sees every session the owner's turn was written to, and every join the interface asked for with the turn as its instruction. The interface gives a checked turn to the other agents first and to the lead last, so by the lead's turn end the core knows whom the turn reached.
  - It keeps a written turn by its session, and asks whose session that is when the lead's turn ends. A decoder that opens again receives its turn before the core has loaded its conversation, as every session's does after the core restarts, so the core may not know the session's agent when the turn is written. Before, the owner's first turn after a restart then reached each agent it mentions twice. A session whose decoder does not route counts the same way. A decoder that names no session cannot be counted.
  - A lead's turn that ends before the core loaded the lead's own conversation is checked when that conversation loads.
  - Each agent the turn mentions and never reached receives it then, once, as the owner wrote it. It shows there as the owner's message, needs no answer, and leaves no mention record, as an owner's turn the interface routed leaves none.
  - An agent the lead's own turn mentions is left to that mention, which recalls the owner's turn.
  - The core remembers for ten minutes, in memory and by a digest of the text, that a turn reached an agent or was written to a session, at most 512 such entries. The same words given to the lead again within that time reach no one twice. A core that ends before the lead's turn does loses the turn's mentions.
  - Only the lead's session is checked. A delivered turn that a decoder took for the owner's is another agent's and is never routed this way.
- **An agent's turn.** When an agent's turn ends, the core reads its final message for mentions. Each mentioned agent receives one turn: who mentioned it, the message, and the conversation's turns since that agent last spoke, at most 8 turns and 16 KiB. A mentioned agent that is not a participant joins first.
- **Replies.** The answer to an agent's mention returns to the agent that mentioned, as a turn, even when the answer mentions no one. Naming the agent that asked is the answer to it, never a new question back. An owner's mention needs no return.
- **A turn that asks another agent first.** Such a turn keeps the answer owed, and the agent's next turn that asks no one answers everyone still waiting. The turn also reaches each waiting agent once, as progress: it opens as an answer, and its closing line says that the answer is still owed and comes with a later turn. Later turns that ask other agents tell the waiting agent nothing more, and a new question from it starts over. The agent that receives progress takes a turn, and that turn is its word on the progress, never its own answer to whoever waits for it: it keeps every answer the agent owes, except to an agent it names. Its closing line says so. An agent in the middle of a chain of three would otherwise settle what it owes with "Understood, I am waiting", and the answer it gives later would reach nobody. The delivery and its delivered turn carry `progress` in the routing state ("State"), so the rule holds when another resident process routes the turn's end. A turn the owner speaks into is an ordinary turn again. Progress stays in its conversation: a waiting agent the turn would reach in another conversation, such as the agent that started a sub-conversation, is told nothing until the turn that asks no one ends, so a question meant for a teammate never arrives there as a report. Before 2026-11-30 the waiting agent heard nothing until some turn asked no one. Two agents then answered the product owner in turns that also mentioned a teammate, the answers stayed owed, and a restart of the core erased them.
- **A busy agent.** A delivery to an agent whose turn is running waits and goes when that turn ends, in the order the deliveries were made.
- **Several sessions of one agent.** An agent can have more than one session on record in a conversation, such as when it joined again after its member worktree was removed. The newest launch record names the session that was prepared last, and that session may sit idle while an older one works. On 2026-11-30 a lead's mention reached such an idle session, and the session that kept committing learned of it 34 minutes later from a teammate (GitHub issue 742). A turn for the agent, a mention or an answer, goes to the session that works now. The resident core decides that from what it decoded itself since it started:
  1. a session whose turn runs, and of several, the one that wrote output last;
  2. else the session the routing state keeps as the agent's last to work here ("State"), which outlives the process;
  3. else the session whose turn ended last, as the process decoded them;
  4. else, when the core knows none of the agent's sessions, the session the newest launch record names, as before.

  A turn runs from the moment the session host writes it, or the session writes output, until the session's `turn_finished`. A session whose process the session host reported as ended (`session.exited`) runs no turn, and stays the agent's session that worked last: its next turn is still sent there, and a join continues it when none of the agent's sessions runs ("Joining"). The core cannot see whether an idle session's process still runs, and after it restarts it knows no session until that session writes. Then the session host decides: it gives the turn to the named session when that session runs, and otherwise asks `room.join` with the sessions it runs ("Joining"). The owner's own turn goes by the interface's lane for the agent, which this rule does not change. Two limits follow from deciding by what the core decoded:
  - When none of the agent's sessions runs and the core knows none that worked, as before any of them wrote, a join continues the session the newest record names. That is the working one once any join continued it.
  - An answer goes to the session of the asking agent that works now, not to the session that asked. They differ only when two sessions of one agent work at once.

- **What a mention is.** `@` followed by the display name of an active team agent of the project, matched without regard to case, at a word boundary, outside code spans and code blocks. Any other `@` text stays text. Lervo's own agents are never mentioned.
- **Bounds.** Agent-to-agent deliveries in one conversation are bounded by ADR-0454's exchange budget, 48 in 10 minutes, and by a depth of 24 from the turn that started the chain ([ADR-0664](../../../decisions/coordination/conversations/agent-organization/0664-keep-a-working-conversation-working.md)): backstops against a loop, sized for a team that works in the conversation. An owner turn resets both. When a bound is reached:
  - the conversation shows that agents paused;
  - the agent that started the exchange receives one more turn, to summarize it;
  - whatever is left open becomes a decision for the product owner, or Lervo debt when no product owner is hired, and never waits on the owner.

## What each session knows

- At its start and at each turn, Lervo's hook context gives the session a room block:
  - who it is;
  - the conversation's participants;
  - the project's team agents with their roles and IDs;
  - how a mention works: write `@Name` when the work needs that agent's role or knowledge, and its answer comes back as a turn.
  - that an agent it mentions joins and works in its own worktree, so each teammate's work inside the conversation's topic goes to that teammate by mention, and that no role, the product owner's included, routes work;
  - that it answers whoever asked, keeps working until the request is done or it is blocked, and then says what it did, what comes next, and what it needs from whom; that the conversation's lead keeps the owner informed and raises what only the owner can decide; and that anyone speaks to the owner directly when only the owner can answer (ADR-0661);
  - that it commits in its own worktree, lands finished, committed work as the project's instructions say, names the commits in its report, and reads but never writes the other agents' worktrees, with each agent's worktree path; `lervo workspace seal` does not exist yet (coordination slice 2), so the block never names it; a reader from before ADR-0661 hears instead that it reads only;
  - how to start a conversation, only for a topic of its own, for itself or handed to the teammate whose topic it is with `--lead` (ADR-0657);
  - that work in this conversation's topic goes to the teammate here, by mention, even when that teammate leads conversations of its own, and that only work belonging to one of those conversations' own topics goes there with `lervo workspace send`, with the open conversations its teammates lead (ADR-0664);
  - for an agent whose role carries `agent.hire`, how to hire: with `lervo agent hire --role <role ID> --name <nickname>`, naming each hire like a person, such as Bora, never by its specialty, which belongs in its role. An agent whose role also carries `organization.coordinate` learns to add a project role with `lervo role add` when no role fits, and to move a teammate with `lervo agent role`; any other hiring agent asks the product owner to add one ([ADR-0662](../../../decisions/coordination/conversations/agent-organization/0662-let-a-lead-shape-the-projects-roles-and-name-hires-like-people.md));
  - that work is handed over and asked for only through Lervo's commands and mentions, never through a provider's own messages to another session, and that no agent stops a process Lervo runs.
- From slice 3, the block also says what each other agent knows from its reviewed expertise, so an agent can pick "the researcher who studied this API last week" by name. It never carries another agent's conversation notes: a session's block recalls only its own agent's notes ([ADR-0648](../../../decisions/coordination/conversations/agent-organization/0648-attest-a-conversation-note-by-its-delivery-receipt.md)).

## The core link and the session host

The resident core decodes every hosted session's output, so it sees each turn end without a new channel. Deliveries ride the decoder's answers, and the session host performs them.

- **Deliveries.** `decoder.decoded` gains `deliveries`, each with:
  - `deliveryId`;
  - `workspaceId`;
  - `agentId`;
  - `sessionId`, which is null when the agent has no session yet;
  - `text`.

  For each delivery, the session host:
  1. Opens the agent's session if it has none, from the launch that `room.join` prepares.
  2. Queues the text behind a running turn.
  3. Encodes the text through `decoder.send` and writes it to the session.
  4. Answers `room.delivered` with the `deliveryId`, or `room.failed` with the `deliveryId` and a code.

  A session takes a delivery once. The session host remembers the `deliveryId` of the last 1,024 deliveries a session took, in memory, for as long as it runs, and ignores one that arrives again: the core may offer a delivery again when it cannot tell whether the session host read it. The diagnostics log records each ignored repeat as `room.delivery_repeated`. What it remembers is the handing over, not the write, so three cases are not remembered and are tried when the delivery is offered again:
  - a delivery that failed, because no session took it. That includes a session whose actor ended before it took the turn, and a terminal session, which writes no delivered turn;
  - a delivery its session took and did not write: the session ended while the turn waited behind a running one or was still in the session's queue, or the write failed. The session tells the delivery worker, which forgets the delivery;
  - any delivery after the session host restarts, because the memory is gone. A delivery offered again then is written again.

- **Joining.** `room.join` (`workspaceId`, `agentId`) prepares a read-access launch for an agent in the conversation's worktree, records it in the launch record's `sessions`, and returns the launch. For the lead of a conversation it started, whose session has not opened, it returns the lead's prepared write launch with `lead: true` (slice 2).
  - Without `instruction`, the join only resumes. When the agent has nothing to resume here, it refuses with `room_resume_unavailable` and changes nothing. That happens when the agent has no record in the conversation, its member worktree is gone, or its provider cannot resume. A turn that mentions the agent starts it again. An empty or oversized `instruction` stays `room_request_invalid`.
  - **The session to continue.** A session host adds one argument to the join, only for a core that advertises `room.running`: `runningSessionIds` names every session the session host runs, whatever conversation each belongs to, at most 256. The core takes only those that are the agent's sessions in this conversation, by its launch records, and continues, in this order:
    1. the agent's session that runs. Of several, the one that works now or worked last by the core's own rule ("Several sessions of one agent"), else the one prepared last;
    2. else the agent's session that worked last by that rule, which the routing state keeps across an idle stop and a restart of the core ("State");
    3. else the session the newest record names, as without the argument.

    The answer is a launch that resumes that session in its own worktree, with or without `instruction`, and the launch record the join writes makes it the agent's newest. The order of the list means nothing.
    - **A session that runs is the answer, whatever else is true.** The join never follows the newest record past it, and never prepares a second session beside it.
      - A member from before ADR-0661 that reads only joins again as a member with the turn it receives ([ADR-0664](../../../decisions/coordination/conversations/agent-organization/0664-keep-a-working-conversation-working.md)), but not while its session runs: the turn goes to the running session. It joins as a member at the next join where that session no longer runs.
      - When the session's worktree cannot be found, the answer still names that session, and carries `worktree` with the reason: `missing` when nothing stands at the path Lervo derives for the worktree, and `foreign` when something stands there that the repository does not list as a worktree. Its launch can start nothing: for either reason it names a path below the launch records file, where no directory can be. So nothing starts inside a directory that may hold the member's work, and nothing starts at the derived path should a directory be made there meanwhile. The session host keeps the running process and ignores the launch, and no member workspace is prepared in its place. Once the session no longer runs, a member whose worktree is `missing` is prepared again as below. One whose worktree is `foreign` is not: the join fails with `workspace_worktree_foreign` ("A session's worktree").
    - The list is used for that one answer. The core stores it nowhere and no event carries it.
    - A list that is not an array, or holds more than 256 entries, is ignored, and the join goes on. Entries of the list that are not strings are skipped.
    - A provider that cannot resume a session has no launch that continues one, so the core ignores the list, and what it knows of the agent's sessions, for it and answers as before.
    - A session that worked last and does not run cannot be continued when its member worktree is gone; the join then follows the newest record.
    - The join writes the session's settings file again, as every join that continues a session does. Its content is the hook handler the core derives for the session's worktree, so it is the same bytes while the CLI and the worktree's own settings files are unchanged. One case differs: opening a conversation adds the claim handler to its lead's file when the worktree's own settings lost it, and a join does not, so a join that continues such a lead's session writes the file without it. The provider reads its hooks when it starts, so the running session keeps the handler it started with.

  - **A session's worktree.** A launch record keeps the branch its session started on, not the worktree's path. The core finds the worktree at the path it derives from that branch, whatever the worktree has checked out now, and only then by the branch that is checked out. Before 2026-11-30 it looked by the checked-out branch alone, so a worktree whose agent had switched branches read as gone: every turn and join of its conversation failed with `workspace_not_found`, and a member's next mention prepared a second member workspace and session beside the one that worked (GitHub issue 742). `workspace.list` lists such a conversation again, and a turn's transcript is read from it.
    - The repository's own worktree list decides what is a worktree. A path that list does not hold is not one, whatever stands there. The derived path and the listed paths are compared by real path: Git lists a worktree by its real path, and a workspaces home reached through a symbolic link spells the same directory otherwise.
    - When no worktree is found, the core says which of two cases it is. Nothing stands at the derived path: the worktree is gone, a conversation's turn or join fails with `workspace_not_found`, and a member is prepared again at its next mention, as before. Something stands there that the repository does not list, as after Git pruned the worktree's entry or a directory was put there by hand: the request fails with `workspace_worktree_foreign`, and its message names the path.
    - `workspace_worktree_foreign` means that Lervo prepared nothing. The directory may hold an agent's work, and a second member workspace beside it would leave that work behind, which is the outcome issue 742 describes. It clears when the worktree is restored or the directory is moved away. The session host shows it as it shows any core code: `room_delivery_failed` or `room_rejoin_failed` with the code.
    - A failure shows only in the conversation whose turn it stopped. So while such a directory stands, `lervo application attention` shows one `workspace_worktree_foreign` item for the workspace, with the path, why turns fail, and what clears it ([operating attention report](../operating-attention/report-contract.md)). A session of that workspace that still runs keeps receiving its turns meanwhile, as above.
- **The owner's turn.** `room.route` (`workspaceId`, `text`) answers the agent IDs the turn goes to, in order: the mentioned agents, or the lead. The ADE sends the turn to each through `session.send`, as it sends one today, joining first where needed.
  - When the check fails with `application_unavailable`, the ADE asks `workspace.list`, which starts the resident process and records its commands, and asks `room.route` once more. `room.route` only reads, so asking twice is safe. Only when the second check fails too does the lead get the turn alone, and the reply card says that the mentions went unrouted. Any other failure is not asked again.
- **Echoes.** A delivered turn reaches the recipient's stream as its user message. The core's decoder for that session knows the delivery it encoded and decodes the echo as a `peer_message` whose `from` is the mentioning agent's display name, never as the owner's message.
  - The interface shows a `user_message` whose first line is a delivered turn's (`[Lervo room] From <name> (<role>):` or `[Lervo room] Answer from <name> (<role>):`) as that sender's `peer_message` too. It keeps the message up to the first blank line before another `[Lervo room]` line, and leaves out the recalled conversation and the guide. A decoder that decoded a delivery unrouted, such as one opened again after its resident process restarted, keeps it in the session's index as a user message. On 2026-11-29 such a reply showed as the owner's message in the conversation, so the interface reads every page and appended item this way, including ones already stored.
- **Room lines.** The core adds `lervo_notice` items to the conversation for what the room does:
  - `room_joined`, with the agent and the agent who mentioned it. An owner's own mention adds no line: the header gains the agent's mark and its speaker line introduces it, so a line would only repeat what the owner just did;
  - `room_paused`, with the turn count and limit;
  - `room_delivery_failed`, with the agent and a code.
- **Advertising.** The core advertises `room.route`, `room.join`, and `decoder.deliveries`. The session host and the ADE use none of them with a core that does not, and an older ADE sees one-agent conversations as before.

## Answers across a restart

The resident core can end while agents still wait for each other: the installed CLI changed, the session host restarted it, or it exited on its own. The answer to a mention must still come back. On 2026-11-30 two answers to the product owner never returned, and a core that restarted 40 minutes later knew nothing of them, because what the room owed lived only in the process's memory.

- **What is kept.** The core keeps the room's routing state in a host-local file ("State, events, privacy, and failure meaning"): the answers agents owe, the deliveries the session host has not sent yet, and each delivered turn whose end is not routed yet. A process that starts reads the file before it serves its first request, and waits at most 2 seconds for it.
- **A turn that still runs.** A decoder that opens again in the middle of a delivered turn takes that turn up with its receipt and depth. Its end is routed as if the process had seen it start: the note is written and the answer goes back.
- **A delivery sent after the restart.** A delivery the earlier process made and the session host sends only now, such as one that waited behind a running turn, is known to the new process. Its `room.mention.delivered` is recorded and its turn has a receipt.
- **A turn that ended unseen.** A delivered turn can end where no process routes it: the core was not running, or the turn's last message was decoded before the decoder opened again. The core then reads the turn back from the session's own transcript through the provider's adapter, and routes the last message the agent published in it. It looks:
  - when it starts, at every delivered turn the file holds;
  - when a session's decoder opens;
  - when the session host writes the session's next delivery while an earlier delivered turn of it is still open;
  - when a turn ends with no message the process followed;
  - when the session host reports that a session's process ended;
  - when a decoder that names no session, or does not route, decodes a turn's end. Such a decoder cannot say whose turn ended, so the core asks the transcript of every delivered turn still open. The turns this sets off wait for a decoder that routes.
- **When a turn counts as ended.** A turn the process follows is left to its own end. Any other is routed only once its end is final. A turn that still runs is never routed from a message in its middle:
  - The transcript shows that the turn is over, not only that the model stopped. Claude Code writes a turn's last message, runs its Stop hooks, and only then ends the turn, 0.7 seconds later at the median and 9 seconds at the 99th percentile of 3,102 turns on one host. In 5.6% of delivered turns there a hook sent the agent on after such a message. The Claude adapter therefore marks a message as its turn's end only when the next lines record that the Stop hooks ran and none sent the agent on. A provider whose transcript marks nothing is read back only by the next two signals.
  - The session host wrote the session's next delivery, which it does only while no turn runs. A later delivered line in the transcript says the same. The owner's own words prove nothing: the session host writes them into a running turn. A delivered turn the owner speaks into keeps its receipt, its depth, and the message it has so far, and its end is routed as its own.
  - The session host reported that the session's process ended. That proves the turn is over, not that its last message is an answer: the turn is routed only when the transcript shows its end, and is otherwise cut off.
- **A turn that was cut off.** A delivered turn whose provider process ended in the middle of it never ends. Its last message is one from its middle, and the core never routes that as the agent's answer, whatever tells it the turn is over. On review of this specification a session that exited mid-turn had "Reading the code." delivered as its answer.
  - The core takes a turn for cut off in two cases: the session's process ended, or its decoder closed, and the transcript does not show the turn's end; or another delivery follows the turn in the transcript, the turn carries no end mark of its own, and the transcript marks the ends of other turns, before the turn or after it. A transcript that marks nothing anywhere cannot tell, and a later delivery there is the turn's end.
  - The turn closes as interrupted, with no note and nothing routed. A core that follows this rule advertises `room.interrupted` ([core link](ade-core-link.md)).
  - Who is told: the agent whose delivery started the turn, when the turn's agent owes it an answer. A turn that a mention started has such a sender. A turn that an answer started, or progress, or the paused exchange's request for a summary, has a sender that asked nothing and waits for nothing, and nobody is told: before, a lead session that ended in the middle of a turn told each agent whose answer it was working on that its mention was cut off. The check is what the routing state holds as owed. So a sender that the agent also owes an answer from an earlier mention is told, though an answer of its own started the turn.
  - The agent that waits for its answer is told once, by a delivered turn in Lervo's own words: its first line names the agent whose turn was cut off, its text is "<name>'s session ended in the middle of the turn your mention started, before it answered.", and its closing line says that the line is Lervo's, that the agent gave no answer and owes none now, that an answer the agent reaches later will not come by itself, and that mentioning the agent again picks the work up: the mention starts a new turn there, and its answer returns. It carries no text of the cut turn.
  - In a sub-conversation the agent that started it is told in the conversation it started it from ("Sub-conversations"). The notice crosses as itself, never as a report: it keeps the closing line that says it is Lervo's, names the sub-conversation on its last line, and says that a mention reaches the agent there, which reports when it mentions the starter. Before, it arrived under the report's guide and read as the agent reporting on its own ended session.
  - The notice stands in place of the answer. What the agent owed the waiting agent is settled, so no later, unrelated turn of the agent is taken for the answer; a new mention creates a new debt.
  - The notice is claimed like any routed turn ("Once"), so two processes tell the waiting agent once between them. It is recorded as the mention it is delivered by, `room.mention.recorded` and `room.mention.delivered`, and adds no event of its own.
  - A session that ends in the middle of a turn the process still follows is not settled at the exit report: the report names no decoder, so the core cannot tell the run that ended from one that resumed since. The turn is settled when the session's decoder closes or is released ([core link](ade-core-link.md), "Concurrency and bounds"), or when the session's next delivery arrives, by the transcript.
- **The turn's own line.** The core finds a delivered turn in the transcript by its own line, which is the first line written to the session after the core recorded the delivery: a delivered turn, or the paused exchange's request for a summary, stamped from 1 second before to 5 minutes after that record, and with the delivery's digest when the routing state holds one. When the first line from then on is another, the provider never received the delivery, and the transcript says nothing of the turn, so one delivery is never read as another.
- **Once.** A delivered turn is routed once, keyed by its `mentionId`. Whoever is about to route it claims the turn first: the claim is written to the routing state under the file's lock, before the answer, and it names the claiming process. The process's live path, its reading from the transcript, and another resident process all claim the same way, and a claim stands while its process runs, so whoever claims second skips the turn. So the turn's end arriving twice, a turn's own end arriving after it was read back, and two processes that both saw the turn all deliver one answer and write one note.
  - **Claimed is not done.** The claim leaves the turn open. The mention closes in the write that records what the turn set off, the deliveries it made and the answers it settled or owes. That write names the claim that routed the turn, and the file takes it only while that claim still holds the turn: everything the routing changed is applied with the close, or none of it. A process that ends between its claim and that write leaves the claim behind, and a process that finds a claim whose process no longer runs takes it over and routes the turn. A process whose claim was taken over while it was only slow has its close refused, and it drops what its routing set off: no delivery is handed out and no note is written.
  - **Close, then answer.** The close is written before the decoder's answer carries the turn's deliveries. A process that ends between the two leaves the mention closed and the turn's deliveries recorded as made, though no session host was handed them, and the core does not offer them again yet ("What is not recovered yet"). The other order would route the turn a second time in the next process. So this state prefers a delivery that is lost over one that is made twice.
  - **The wait.** A decoder's answer for the end of a delivered turn waits for its claim and then for its close, at most 2 seconds each; past that, or when the file cannot be written, the process decides alone, as it did before the state was kept.
  - **Whether a process runs** is what the system says of its process ID. An ID the system gave to another process keeps a claim standing until the turn's entry expires.
- **Two processes.** During a CLI upgrade the old process still ends the turns it holds while the new one takes new work ([core link](ade-core-link.md), "Transport"). Each change to the routing state is applied to the file under its lock, on top of what the file holds, so neither process undoes the other. A process reads the file again at each turn's start, and takes up a delivery the other one made. A turn both processes see is routed by the one whose claim the file took first.
- **A conversation that loads late.** A turn that ends before the core loaded its session's conversation waits in memory and is routed when the conversation loads; the turn's end asks for the load again. Before, such a turn was dropped without a line.
- **How a recovered turn reaches the session host.** The turns a recovered end sets off ride the next `decoder.decoded` answer of any session whose decoder routes, at most 16 in one answer. The room lines such an end would have added, such as "Arin joined", are not shown. A recovered delivery that fails shows its `room_delivery_failed` line in the session whose answer carried it, which can belong to another conversation.

What is not recovered yet:

- A delivery the core made whose `decoder.decoded` answer the session host never read, because the answer came after the 30 second deadline or the process ended first. The core cannot tell it from a delivery that waits behind a running turn, so it does not offer it again. The session host now ignores a `deliveryId` that a session already took ("The core link and the session host"), so the core can offer such a delivery again without the agent getting the turn twice; it does not do so yet.
- A recovered delivery on a host where no session produces output. It waits, in memory, for the next decoder answer. A process that ends meanwhile loses it.
- The conversation a report came from ("Sub-conversations"), which the core still keeps in memory. After a restart, the answer to a report joins the reporter in the parent conversation instead of going back down.
- After a restart, the owner's own turn to a session takes over a delivered turn of it that is still open. When that earlier turn ended without an end mark while no process ran, the owner's turn's last message is routed as its answer and noted, and the earlier turn's is never read. It needs an end the transcript does not mark: every turn of a provider that marks nothing, and four of 2,957 turns of Claude Code on one host.
- A claim can go to a process that cannot deliver at once. When a new process claims a turn the old one still follows, the old one skips it, and what the turn sets off waits for the new process's next decoder answer. The window is the moment between the line the Stop hooks leave and the turn's end.
- The owner's turn whose mention check failed. When `room.route` fails with `application_unavailable`, the ADE asks `workspace.list` and asks `room.route` once more, and the session host asks the running process what it advertises before it refuses a command ("The core link and the session host"; [core link](ade-core-link.md), "Failure meaning"). A check that fails both times leaves the turn with the lead alone, and the reply card says so. That happens when the resident process cannot start, or exits with the second request waiting. A check that gets no answer in time (`application_timeout`) fails once: the ADE does not ask it again, and the turn reaches the lead alone the same way. The core sees none of these failures, so it can neither record the check nor repeat it. It routes such a turn's mentions itself when the lead's turn ends ("Routing"), which is later than a checked turn reaches them.
- A delivery whose `room.join` was written and whose resident process then ended. It shows as `room_delivery_failed` ("State, events, privacy, and failure meaning"). The session host does not send the join again, because nothing establishes that a join is safe to run twice. It does not remember a failed delivery, so the delivery is tried when the core offers it again.

## The ADE

- **One timeline.** The conversation opens every participant's session and shows their items in one timeline, ordered by `createdAtMs`. A `peer_message` that a delivery produced does not show, because the mentioning message it repeats already does. One with `origin` shows, because it came from another conversation and nothing in this timeline repeats it; it names that conversation, by relation between one agent's own conversations ("From the parent conversation Rebuild plan") and by sender otherwise ("From Bora, in Rebuild plan") (ADR-0670). The owner's turn sent to several agents shows once. Copies with the same text in different sessions count as one turn while each arrives within 120 s of the previous copy, because the mentioned agents join one after another, each within the core link's command deadline. A session's own repeat of the same words is a new turn.
- **Speakers.** When the speaking agent changes, a line with its mark, name, and role precedes its turn. A conversation with one agent looks as it does today. Marks appear only where an agent is named, speaks, or works (ADE craft rules, 20).
- **Mentions.** A mention of a team agent, in the owner's turn or an agent's, shows as a quiet pill: the name in the link color on a faint accent fill, a step heavier than the text, exactly where the core would deliver it. Other `@` text stays text. Room lines read as quiet lines without a mark: "Arin joined · mentioned by Ciel", "Agents paused after 12 turns in 10 minutes", and "Lervo could not deliver Ciel's mention to Tarin (agent_suspended)".
- **The header** shows the participants' marks, the lead first, and gains a mark when an agent joins.
- **Reopening members.** Opening a conversation follows each member's session. A session that does not run reopens through `room.join` without a turn. The member's lane then follows the session the core answers with, which may be a new one, and replaces the agent's older lane, so each agent has one lane. Before 2026-11-29 the ADE kept waiting on the old session and showed `room_rejoin_failed` with `session_not_found`. When the core answers `room_resume_unavailable`, the lane shows "Arin has no session here to resume. Mention Arin to start again." Any other failure shows "Lervo could not reopen an agent's session here (<code>)".
- **The working line** keeps one row. In a conversation of several agents at work, it names each working agent and what it does, such as "Ciel · Editing retry.ts, Arin · Reading"; with the lead alone at work, it reads as before. While no work runs and the agents wait at the exchange budget, the row holds a still, quiet line, "Agents paused at 48 turns in 10 minutes · Reply to start again", from the newest `room_paused` line in any of the conversation's sessions until the owner's next turn. The room line alone scrolled away under the summary, and on 2026-11-29 the owner read the quiet room as a team that had left.
- **The owner's mentions.** Typing `@` in the reply card offers suggestions above the card, at the caret's left, while the field keeps the focus: the conversation's participants first, then the other team agents, "joins when mentioned". Typing narrows the list, Up and Down move, Return or Tab chooses, and Escape closes it. Choosing writes `@Name `, and every mention in the field shows as the same pill as in the conversation, drawn behind the field's own text so the caret and the selection stay the field's.

## Across conversations and agent-started conversations (slice 2)

- **Mentioning across conversations.** A mentioned agent that works in another conversation joins this one with a new session here; its session there continues undisturbed. Its own conversation gains one quiet line, "Ciel answered Iris in Log format", which opens the answer.
  - The ADE reads the line from the core's `room.answers`, which answers from the rooms' schema-15 records. The answers are the mentions delivered to the conversation's lead in conversations it joined, newest first, at most 50. A conversation the lead leads shows its own answers, so none of those points there. Before 2026-11-28 they did, and every conversation a product owner led repeated a line for each turn of the others.
  - The lead is the record that writes, never a joined agent's newer record.
  - The ADE keeps one line per other conversation and agent, at the newest answer there.
  - The ADE reads again whenever the lead's session changes status. It places each line at its delivery's time in the timeline, and its title opens the other conversation. An answer outside the loaded pages waits until a page reaches it.
  - A repository below schema 15 has no records and shows no line. The ADE asks only a core that advertises `room.answers`.
- **Agent-started conversations.** Work that is an agent's own and belongs apart from the conversation it is in, such as a fix it found while reviewing, gets a conversation the agent starts and leads ([ADR-0644](../../../decisions/coordination/conversations/agent-organization/0644-keep-agent-coordination-in-conversations.md)). Nothing waits on the owner.

### Sub-conversations

A conversation an agent starts from another is that conversation's sub-conversation ([ADR-0666](../../../decisions/coordination/conversations/agent-organization/0666-let-a-conversation-hold-sub-conversations.md)):

- **Parent.** Every hosted session carries its conversation's ID as `LERVO_CONVERSATION_ID`, and `lervo workspace start --started-by` records it as the new conversation's `parent`. `workspace.list` reports it as `parentWorkspaceId`, and the conversations above it, nearest first, as `ancestorWorkspaceIds`, closed ones included, up to 16. The sidebar and the header place a sub-conversation whose parent was closed under its nearest listed ancestor (ADR-0666, amended 2026-11-29).
- **Reports up, answers down.**
  - In a sub-conversation, a mention of the agent that started it goes to that agent in the parent conversation as a report (envelope reason `report`), not to a copy here. The lines are `reported_to` here and `reported_from` there.
  - That agent's next mention of the reporter in the parent goes back down to the sub-conversation as an answer. The lines are `answered_to` there and `answered_from` here.
  - The router remembers at most 64 reporters per conversation.
- **When to open one.** The room block names it: a long, separate stream of work, a deep exchange between specialists, or parallel work. Short work, answers, decisions, and coordination stay in the conversation. Work on an open sub-conversation's topic goes there with `lervo workspace send`. The block lists the conversation's open sub-conversations, at most 12.
- **Closing.** The lead runs `lervo workspace done` after its final report, which records `doneAt` in the conversation's host-side profile. `workspace.list` reports it. Once no session of it works or waits on the owner, and the owner is not reading it, the ADE closes it as the header's close does. A refused close leaves it open, and is not tried again while the ADE runs.
- **The sidebar and the header.** See [Lervo ADE motion](ade-motion.md), "Moving a row" and "Working status", and ADR-0666.

### How an agent starts a conversation

1. **The command.** In its session, the agent runs `lervo workspace start --repository <project> --started-by <agent> [--lead <teammate>] --title <title> --json`, with the first turn on standard input, as the room block tells it with its own IDs and the team's filled in.
   - Without `--lead`, the agent leads. With it, the agent hands the conversation to the teammate whose work it is ([ADR-0657](../../../decisions/coordination/conversations/agent-organization/0657-let-an-agent-hand-work-to-a-teammates-own-conversation.md)).
   - The command prepares the worktree and the lead's write launch, with the lead as the only participant, and records `startedBy` in the hosted launch record.
   - It opens no session. It records a pending start that holds the first turn until the session opens: the lead as `agentId`, and the starter as `startedBy` when the starter is not the lead. It returns the new conversation's workspace ID.
   - A read-access session's allowlist admits the command, since it changes no file in the worktree.
2. **The guard.**
   - `--started-by` and `--lead` must each name an active team agent of the project (`participant_invalid`).
   - `--started-by` must equal the calling session's `LERVO_AGENT_ID` (`agent_not_caller`), so an agent starts conversations only as itself, for itself or for any teammate.
   - An agent starts at most 12 conversations an hour (`conversation_start_limited`). This is a backstop that keeps a runaway loop from filling the sidebar, never a gate on handing work out (ADR-0657).
3. **The delivery.** When the starting agent's turn ends, the core reads the pending starts that agent made and adds one delivery for each: the new `workspaceId`, the lead, no session, the first turn as the starter's message, and the calling session as the source. A handed conversation's first turn tells the lead that it leads, changes the files, and mentions the starter when it needs it or when the work is done. The source conversation shows a quiet line, "Ciel started Fix retry budget", which opens the new conversation.
4. **The lead's session.** For a delivery to the lead of a conversation that started for it, which has no session yet, `room.join` returns the prepared write launch with `lead: true` instead of preparing a read-access one. The session host starts it as the workspace's own session, with the delivery as its first turn, so the owner opening the conversation finds it already running.
5. **What the new conversation shows.** A quiet line, "Started by Ciel in Log format", which opens that conversation, and then the first turn as Ciel's message under Ciel's speaker line. The sidebar lists the conversation like any other, by its title.

A start that fails after the command returned shows in the source conversation as "Lervo could not start Ciel's conversation (<code>)", and the pending start is dropped. A pending start whose source session ended before its turn ended is delivered at the next turn end of any of the agent's sessions, or dropped after an hour.

### How an agent sends work to a teammate's conversation

Work for a conversation a teammate already leads goes there rather than to a new conversation ([ADR-0657](../../../decisions/coordination/conversations/agent-organization/0657-let-an-agent-hand-work-to-a-teammates-own-conversation.md)).

1. **The command.** The agent runs `lervo workspace send --workspace <workspace> --from <agent> --json`, with the request on standard input. The room block lists the open conversations each teammate leads, by lead, workspace ID, and branch, at most 12. A read-access session's allowlist admits the command.
2. **The guard.**
   - `--from` must be the calling session's agent (`agent_not_caller`).
   - The conversation must have a lead (`send_target_invalid`).
   - The lead may be the sender when it sends from another conversation's session ([ADR-0670](../../../decisions/coordination/conversations/agent-organization/0670-let-a-lead-send-work-between-its-own-conversations.md)). A send to the calling session's own conversation, or from a session without `LERVO_CONVERSATION_ID`, is refused (`send_target_self`).
   - Both must be active teammates (`participant_invalid`).
   - An agent sends at most 24 times an hour (`conversation_send_limited`), a backstop.
   - Conversations one agent leads send each other work at most three times in a row within an hour, counted across all of them, until the owner speaks or another agent sends in one of them (`conversation_send_loop_limited`), a backstop.
3. **The delivery.** The command records a pending send beside the pending starts: the lead, its session, and the conversation's title. When the sender's turn ends, the core delivers the request to the lead's session as the sender's message. The message tells the lead to do the work there and to mention the sender when it needs it or when the work is done. A send between one lead's own conversations also records the sender's conversation and how the two relate (`sub`, `parent`, or `own`, from the sub-conversation links), and its message says the work comes from the lead's parent or sub-conversation and asks for one send back when the work is done. The resident drops the send once delivered, so a restarted core never delivers it twice.
4. **A stopped lead.** A lead whose session stopped, such as one that rested, resumes through `room.join` as the conversation's own session, not as a joined agent's, and then receives the turn.
5. **What the conversations show.**
   - The sender's conversation shows "Bora sent work to Port the verifier".
   - The lead's conversation opens the turn with "Sent by Bora from Rebuild plan", then the request as Bora's message.
   - When the core names how the two conversations relate (`relation` `sub` or `parent` on `work_sent` and `work_sent_from`, ADR-0670), the lines name the relation instead of the agent: "Sent work to the sub-conversation Checker" and "From the parent conversation Rebuild plan". A request that this conversation's own lead sent from such a conversation shows without "From <name>", since the line above names where it came from. Each title opens its conversation.
   - Each title opens the other conversation.
   - Between one lead's own conversations the lines carry `relation` and name the conversations instead of the agent: "Sent work to the sub-conversation Verifier" and "From the parent conversation Rebuild plan" (ADR-0670).

## Memory from conversation (slice 3)

- After each turn an agent publishes in a conversation, the agent records a `conversation_note`, its own summary of what it committed to, learned, or decided, as ADR-0454 defines:
  - at most 512 characters;
  - agent-scoped and non-canonical;
  - expires after 30 days.

  Event schema 16 adds this kind to `agent.context.promoted` before any writer emits it; older envelope versions refuse it ([event envelope compatibility](../events-and-privacy/event-envelope-compatibility.md)).

- A note is attested by its delivery's receipt rather than by a review of its words ([ADR-0648](../../../decisions/coordination/conversations/agent-organization/0648-attest-a-conversation-note-by-its-delivery-receipt.md)). In v1 only a turn delivered to the agent by another agent's mention writes a note. An owner's direct turn to the lead has no receipt and writes none. A note stays with its own agent and reads as its own.

- **The writer.** When a delivered turn ends, the resident's room router hands the turn's last published message to the note writer, off the turn's answer path. A turn read back from its transcript ("Answers across a restart") writes its note the same way, once.
  - The message is the agent's own final text, never tool output. The writer drops its fenced code blocks and quoted lines, so a note never repeats another agent's words verbatim. It then collapses the whitespace and cuts the text at a word within 512 characters. A message with nothing left writes no note.
  - It promotes the result as the agent's `conversation_note` through the same path `lervo agent context promote` takes.
  - The note's subject is `conversation/<conversation>/<mention>`, and its source and review are the delivery's `room.mention.delivered`. It expires after 30 days.
  - The writer records nothing below event schema 16. It gives up after 10 seconds, and a note its receipt cannot attest yet is not written. None of these changes the turn.

- Reviewed decisions and feedback reach the agent's expertise layer through the knowledge resident, as ADR-0641 sets. The room block reads both. A session's block recalls its own agent's three newest notes, labeled as notes it wrote itself and no one reviewed. The recalled notes take at most 2,048 bytes, and the block waits at most one second for them before the session starts without them. A note reaches only its own agent: its block and its materialized context; the ADE profile does not show it ([Lervo ADE agents](ade-agents.md), "The profile"). The repository's compact context, which every session receives, never reads agent context.

## State, events, privacy, and failure meaning

- **State.** Rooms keep host-local operational state beside the hosted launch records:
  - the launch record's `sessions`;
  - a mention log per conversation, at most 512 entries with the oldest dropped. Each entry holds `mentionId`, `deliveryId`, the mentioning agent or the owner, the mentioned agent, the depth, the state, and the times.
  - pending starts beside the launch records, mode 0600, at most 16, each with the new workspace ID, the starting agent, the title, the first turn, and the time. A pending start is dropped once its session opens or after an hour, so the first turn then lives only in the provider's transcript, as an owner's instruction does.

  - the routing state, `room-routing.json` beside the launch records, mode 0600, written whole and atomically under the file's lock. Entries older than 24 hours are dropped when the file is read, and each list drops its oldest entries past its bound. It holds:
    - `owed`, at most 512: `workspaceId`, `agentId` (the agent that was asked), `waiting` (the agent that asked), `atMs`, and `told` once a turn that asked another agent first reached the waiting agent as progress;
    - `deliveries`, at most 256, each a turn the session host has not sent yet: `deliveryId`, `depth`, `from` (the sender's display name), `atMs`, and, when it has them, `mention`, `origin`, `owner` for the owner's own turn, `progress` for a progress turn, and `digest`, a SHA-256 digest of the turn's text with its white space collapsed;
    - `receipts`, at most 256, each a delivered turn whose end is not routed yet: `mentionId`, `sessionId`, `depth`, `eventId` (its `room.mention.delivered`), `mention`, `deliveredAtMs`, the delivery's `digest` and `progress` when it had them, and `claim` while a process routes the turn: the claim's name `by`, its `holder` (the process's ID and an instance ID), and `atMs`;
    - `answered`, at most 1,024: `mentionId`, `atMs`, and `by`, the claim that routed the turn, so no turn is routed twice;
    - `worked`, at most 512, one for each agent in each conversation: `workspaceId`, `agentId`, `sessionId` (the agent's session that began or ended a turn last), and `atMs`. It is written when that session changes, and dropped only at its bound, never by age, so an agent that rested for a day is still reached in the session it worked in. An entry that is malformed is skipped, and one that names a session the agent no longer has here is ignored; the newest launch record then decides.

    A `mention` holds the repository's root, the provider, `workspaceId`, `fromAgentId`, `toAgentId`, and whether the delivery brings its agent into the conversation. An `origin` holds the code of the line a turn from another conversation opens with, that conversation's ID, and how the two relate.

  Message text stays in the providers' transcripts. The mention log and the routing state hold no text. The routing state holds a session's ID, which never leaves the host, and no event carries it.

- **When the routing state fails.**
  - A file that is missing, unreadable, or malformed when a process starts reads as empty: the room works as it did before the state was kept, and an entry that is malformed is skipped alone. While a process runs, such a file holds what the process holds, and the next change writes it whole again, so deleting the file or one failed read never empties the room.
  - A file that is there and cannot be read as a whole is set aside, not written over. That covers a file that does not parse, one over 4 MiB, and one whose content is no routing state at all. The core renames it beside the routing state, under the file's lock, and goes on as above. A missing file sets nothing aside.
    - The first four are named `room-routing.json.unreadable.<time>`, with the time in milliseconds at which the core found the file, and nothing ever replaces them. While four stand, a later one is named `room-routing.json.unreadable.latest` and replaces the one of that name. So there are at most five files, and a file the owner has not seen is lost only when it was the latest and a newer one came.
    - A file set aside keeps what the routing state held: mode 0600, identifiers, names, depths, and times, never message text. Nothing reads it back.
    - While one stands, `lervo application attention` shows one `room_routing_unreadable` item for it, with its path and since when ([operating attention report](../operating-attention/report-contract.md)). The item of the `latest` file says that an earlier file in its place was replaced. Before, such a file read as empty and was overwritten, so a room that lost what its agents owed each other showed nowhere.
    - The owner removes a file to clear its item. Lervo never removes one, because it is the only record of what was lost.
    - When the rename fails, the file stays where it is and the next change writes over it, as before the file was kept. No item appears then.
  - A file that cannot be written keeps the process's changes in memory, at most 1,024, and the next change writes them. A process that ends first loses them.
  - Changes reach the file off the decoder's path, so a process that is killed can lose the last change it made. The answer then returns only if its turn's end is seen.
  - An entry dropped at its bound or after 24 hours gives up what it kept: an answer owed is no longer returned, and a delivered turn's end writes no note.

- **Events.** Each carries identifiers, counts, and times only, never message text. A session appears only as `providerSessionDigest`, the digest the hosted session events carry, so its UUID stays on the host. They need event schema 15; readers ship first, and the [payload contracts](../events-and-privacy/event-envelope-compatibility.md) define each:
  - `room.participant.joined`: `workspaceId`, `agentId`, `providerSessionDigest`, `mentionedBy` (an agent ID or `owner`), `occurredAt`.
  - `room.mention.recorded`: `workspaceId`, `mentionId` (`mnt_` and 24 hex digits), `fromAgentId` (or null for the owner), `toAgentId`, `depth` (0 to 8), `occurredAt`.
  - `room.mention.delivered`: `mentionId`, `providerSessionDigest`, `occurredAt`.
  - `room.mention.failed`: `mentionId`, `code`, `occurredAt`.
  - `room.exchange.paused`: `workspaceId`, `agentTurnCount` (0 to 1,000), `limit` (1 to 1,000), `openerAgentId` (or null when the core saw no owner turn open the exchange), `occurredAt`. The chain stopped and nothing was lost.
- **Who records them.** The resident's room router records the events off the decoder's path, in the conversation's registered repository, only while its writer selects schema 15 or later.
  - `room.mention.recorded`: when a turn's mention becomes a delivery.
  - `room.mention.delivered`: when the session host writes the delivered turn, preceded by `room.participant.joined` when the delivery brought its agent into the conversation.
  - `room.exchange.paused`: at the exchange budget.
  - Each event's ID derives from its content, so recording one twice keeps one. A store that cannot take them changes nothing in the room.
  - `room.mention.failed` has no writer yet: the session host shows a failed delivery in the conversation, but does not report it to the core.
- **Failures.** A mention that cannot be delivered shows as a room line and as attention, and is never retried silently.

| Code                         | Meaning                                                                                |
| ---------------------------- | -------------------------------------------------------------------------------------- |
| `mention_target_inactive`    | The mentioned agent is suspended or retired.                                           |
| `room_session_unavailable`   | The agent's session could not start, such as when no one is signed in to its provider. |
| `room_delivery_failed`       | The session host could not write the turn to the agent's session.                      |
| `exchange_paused`            | The exchange budget or depth bound stopped the chain.                                  |
| `agent_not_caller`           | `--started-by` names an agent other than the calling session's. Nothing was prepared.  |
| `conversation_start_limited` | The agent started 4 conversations in the last hour. Nothing was prepared.              |

- A mention grants no repository authority. Work a mention asks for runs under the mentioned agent's own assignment and lease.

## Channels (later)

Channels may later group conversations by topic, as Discord channels group threads. They organize conversations and are not rooms for agents (ADR-0644). Nothing in S2g waits for them.

## Open items

- How long a joined agent's session stays open after its last turn before the session host stops it.
- One session for an agent in a conversation. "Several sessions of one agent" only chooses among them. What still starts a second session next to a working one is `room.join` without a turn, which the interface asks to reopen a lane and which continues the newest record's session whether or not another session of the agent runs. The session host knows which sessions run; the core does not.
- The gaps "Answers across a restart" lists: deliveries whose answer the session host never read, recovered deliveries on a host with no decoder traffic, the conversation a report came from, and the mention check and the `room.join` the session host refuses. All but the third need the session host or the ADE.
- Why the resident core routed nothing for delivered turns from 02:26 to 03:05 UTC on 2026-11-30 while it still ran. It recorded the usage of those turns, so it decoded their ends. The likeliest cause is in the session host: after a resident process ends, a decoder that opens before the new process's commands are recorded opens without its session and without deliveries, so the core cannot tell whose turn ended ([core link](ade-core-link.md), "Failure meaning"). The session host's fix is separate. The core now reads such a turn back from its transcript, and a turn that ends before its conversation loaded waits for the load. A routed decoder's opening is also answered only once its conversation loaded, at most 2 seconds later, so the session host's first request for it already routes ([core link](ade-core-link.md), "Requests and responses").
