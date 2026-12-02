# Turns that waited, and anchors that moved

Status: `proposed` (design memo for review)
As of: 2026-12-01

This memo proposes the fix for GitHub issue 734 (plan item `pli_b0fbb2e0`). It amends "A busy agent" in [Lervo ADE rooms](../ade-rooms.md). It also defines the anchor check that [ADR-0693](https://github.com/kimjh96/lervo/pull/865) memory delivery reuses.

## The problem

- A delivery to an agent whose turn runs waits in the session host's per-session queue (`waiting` in `apps/ade/session-host/src/native/deliveries.rs`). When the turn ends, the session host writes the oldest one. Each delivery then starts its own turn, so N messages cost N turns, oldest first.
- Each of those turns also carries up to 8 recalled turns. An agent reads an old request with old context and answers it. It reaches the newest request last, if at all.
- On 2026-12-01 the head of PR 865 moved at least 15 times between 07:52 and 08:28Z, and force-pushes removed several heads from the branch. Orin and Noel kept answering about heads that were already gone (`944d43f17`, `ca773d257`, `e8fb9354a`, none of them on the branch now). Each answer cost a full turn and led to another correction.
- Issue 734's comments show the same thing with a lead's three messages: fix, rebuild, then stop. The agent answered only the first, twice.

## Decision

### 1. The core holds a busy session's deliveries and gives them as one turn

- The core knows when a session's turn runs from what it decoded ("Several sessions of one agent").
- **What is held.** The router's own deliveries to a session whose turn runs: mentions, answers, progress, the cut-off notice, a stopped loop's summary, and crossings. They are kept in the routing state as `held` for that session and are not handed to the session host. The owner's turns, conversation starts, and `lervo workspace send` work are never held. They keep their own paths and go to the session host's queue as they do today.
- **When it goes.** At the session's `turn_finished`, every delivery held for it becomes **one** delivery, the batch. A single held delivery is a batch of one, so its anchors are checked too. The batch rides the turn's decoder answer once that answer settles (`settled` in `room-link.ts`): the turn's events go out at once, and the batch follows the anchor check.
- **The session stays busy until the batch is handed over.** From `turn_finished` until the batch's decoder answer is written, the session is `releasing`. For routing, `releasing` counts as running, so a mention made during the anchor check is held too and joins the batch. The batch is assembled after the check, from everything held at that moment. Anchors of messages that joined late are checked in a second, cache-served pass within the same 10-second limit. Once the core hands the batch over, it counts the session as running, as it does for any turn the session host writes. A `room.failed` for the batch makes the session idle again.
- **The hold limit.** A session that holds deliveries and has written no output for 20 minutes, while the core still believes its turn runs, releases them as a batch. A long command such as `pnpm check` can write nothing for more than 5 minutes, so a shorter limit would fire during ordinary turns. That covers a `turn_finished` the core missed, such as a cut-off turn or a decoder that never saw the end. A released batch joins the deliveries that ride the next decoder answer of any session, as recovered deliveries do today, at most 16 per answer. Releasing early is safe: the session host's queue still holds the batch behind a turn that really runs. A batch the limit released says so on its count line: `Your turn may still be running; the state below was checked at <time>, before it ended.` A message that arrives after the release starts a new hold. The existing settle points (decoder close or release, session exit) also release at once. Nothing is held past `ROUTING_KEPT_MS`.
- **After a restart.** A restarted core knows no running session, so neither a turn end nor the hold limit would fire for what it holds. Each session's batch goes out with that session's own routed `decoder.open` answer instead. After a restart, the session host opens every session's decoder again, routed, and the core answers once it has loaded the session's conversation ([core link](../ade-core-link.md), "When the core starts routing"). The answer carries the batch: the text read back (section 2) and the anchors checked. So a batch reaches its session at load time whether the session is idle or busy, without waiting for another session to speak. The core answers a routed open within 2 seconds, so the batch is built within what is left of that bound: an anchor not checked by then goes out `unverified` (`timeout`), as any check that did not finish. Only a read-back of held text that has not finished by then leaves the open's answer without the batch. The batch then rides the next decoder answer of any session, as recovered deliveries do. After a restart, every session's decoder opens again, so such answers follow within seconds. An idle session takes it as its own turn. A busy one queues it behind the running turn, so the batch's count line says, as for the hold limit: `Your turn may still be running; the state below was checked at <time>, before it ended.` A session whose decoder never opens again, because its process ended, gets its batch as any delivery to an ended session goes, through a join. Held entries stay in the routing state until a session host takes them, so the in-memory bound on recovered deliveries drops none of them.
- The session host's queue is unchanged. It still catches the race where the core believed the session idle while the session host had already started a turn, such as the owner speaking.

Why the core and not the session host:

- The anchor check needs the repository, the plan ledger, and the forge. Those are in the core, not in the session host.
- Receipts, owed answers, and depth are core records. Merging in the session host would need a second protocol for "one write, several deliveries".
- The session host stays provider-neutral and unchanged.

### 2. A held message's text across a restart

The routing store never holds message text, and this memo keeps it that way. A held delivery keeps metadata only:

- the sender and the source session;
- the source conversation;
- the reason;
- a digest of the sender's message alone, not of the envelope;
- when it was made.

The text stays in memory while the process runs. After a restart, the core rebuilds each held message before the batch goes out:

- **Mentions, answers, progress, and crossings.** The message is the final message of the sender's turn. The core reads the source session's transcript, as turn recovery already does, and takes the last agent message whose digest matches.
- **The cut-off notice and a stopped loop's summary.** These are Lervo's own text, made again from the sender's name.
- **Failure meaning.** When the transcript cannot be read, or no message matches, the batch carries a Lervo line in that message's place: `Lervo restarted and could not read back <name>'s message sent at <time>. Ask <name> for it if you need it.` The mention closes as `room.mention.failed` with a new code, `held_text_unreadable`. An answer the sender owed the receiver is settled, as for a cut-off turn. Nothing is dropped without a line.

### 3. The batch envelope

The first line stays a delivered turn's first line, so every reader that exists today keeps working.

```text
[Lervo room] From Yuna (Product Owner):
<the newest message>

[Lervo room] Waited: the message above was sent at 08:22:58Z in "제품 개발". Marks: names commit 944d43f17, which is not the head of PR #865.
pli_1a2b3c4d was not checked: its prefix matches two plan items.
3 messages arrived while your last turn ran. The one above is the newest; older ones follow, newest first. Where two from one sender in one conversation conflict, the later one holds.
Current state, checked 08:23:10Z, after your turn ended:
- PR #865: open, head ca2f5721c.
- pli_b0fbb2e0: in progress.

[Lervo room] From Orin (Adversarial Reviewer), sent 08:19:38Z in "Keep room answers and mention checks":
Marks: names commit e8fb9354a, which is not the head of PR #865 and is no longer on its branch.
<message>

[Lervo room] Answer from Yuna (Product Owner), sent 08:11:06Z in "제품 개발":
Marks: Yuna wrote again later in this conversation (above).
<message>

[Lervo room] Earlier in this conversation:
- ...

[Lervo room] <one guide line for the batch>
```

- **Order.** The newest message comes first, then the `Waited:` block, then the older messages, newest first. The first line has to be a sender line for the readers below. So the `Waited:` block opens right after the newest message, and its first line is about that message: when it was sent, where, and its marks. A mark includes an anchor of that message that was not checked, with the reason. The next line says which other checks did not finish, before the count and the current state. That is the top of everything Lervo adds. Every message in a batch, the newest included, carries its time, its conversation, and its marks.
- **The marker.** `[Lervo room] Waited:` marks a batch. An older message's first line is `[Lervo room] From|Answer from <name> (<role>), sent <time> in <conversation>:`; a batch of sent work puts the date before the time, and the reader takes both. Its own `Marks:` line follows when it has marks. Every message names its source conversation, because crossings can bring messages from several conversations into one session. A conversation is named by its title, quoted as `ownConversation()` quotes it, the target's own conversation included. The title is the owner's, else the workstream's, else the branch, on one line of at most 80 characters. A title not found within 1 second leaves the conversation's ID in its place, so a message never waits longer or is lost over it.
- **The core's readers.**
  - A routed decoder knows the batch it encoded, so it decodes the echo from its records, not from the text: one `lervo_notice` `room_waited` with the count, then one `peer_message` per message, newest first.
  - `readEnvelope` reads the first line as today and learns the `Waited:` block and the older first lines. So an unrouted echo after a core restart shows every message as its sender's.
  - `ownerWrote` and `unchecked()` never see a batch as the owner's turn, because `readEnvelope` returns the sender for it.
- **Older readers.** An interface or core from before this change matches the first line. It shows the newest message as its sender's and drops everything after the first blank line before `[Lervo room]`, as it does with recall today. No part of a batch shows as the owner's message.
- **Sources.** A batch has no single trailing `Sent from conversation` line. The source is on each message's first line, and on the `Waited:` line for the newest message. An older reader therefore shows the newest message without its origin line. Nothing else is lost.
- **The guide line** says to answer each sender here, that the answer returns to whoever waits for it, and that messages from another conversation are answered by mentioning their sender, as for a crossing.

### 4. Marks and bounds

- **Later message.** An older message is marked when the same sender has a newer message in the batch from the same source conversation. The product owner decided this on 2026-12-01 ("Decisions from review"). Lervo cannot tell from the text whether the later message replaces the earlier one. It says only that a later one exists, and the `Waited:` line says the later one holds where they conflict.
- **Anchors.** A message is marked for each anchor it names that is `moved`, `closed`, or `unverified`. A commit is reported as what the message named, never as what it was: "names commit X, which is not the head of PR N". The same commit may be a base or a merge commit.
- **Recall.** Once for the batch, from the target session's own conversation only. It ends before the oldest batched message and leaves out the batch's own messages, within the existing 8 turns and 16 KiB.
- **Size.**
  - A batch carries at most 12 messages in full and 32 KiB of message text.
  - Beyond either limit, the oldest messages are cut to their first line, their marks, and `(<n> characters left out. Ask <name> to repeat it if you need it.)`.
  - Beyond 24 messages, the oldest are only counted, by sender: `and 5 older messages from Juno and Mira. Ask them to repeat what you need.`
  - A cut or counted message's mention still closes with the batch, because the line tells the receiver how to get the text back. No agent command reads a conversation's messages, so the line never points to one.
- Acknowledgement-only messages are not dropped. Lervo cannot tell an acknowledgement from a short answer without judging meaning. In a batch, though, each one costs a few lines instead of a full turn.

### 5. One anchor check, shared with memory delivery

One function decides whether an anchor still names current state. Room batches use it first. ADR-0693 memory delivery reuses it unchanged.

```ts
type Anchor =
  | { kind: "pull_request"; repository: string; number: number; commit?: string }
  | { kind: "plan_item"; itemId: string }
  | { kind: "tag"; name: string; commit?: string }
  | { kind: "file"; path: string; sha256: string };

type AnchorState =
  | { verdict: "current"; anchor: Anchor; now: AnchorNow; checkedAtMs: number }
  | { verdict: "moved"; anchor: Anchor; now: AnchorNow; checkedAtMs: number }
  | { verdict: "closed"; anchor: Anchor; now: AnchorNow; checkedAtMs: number }
  | { verdict: "unverified"; anchor: Anchor; reason: UnverifiedReason; checkedAtMs: number };

function checkAnchors(anchors: readonly Anchor[], probes: AnchorProbes): Promise<AnchorState[]>;
```

| Anchor       | `current`                                               | `moved`                                                                                  | `closed`                                       |
| ------------ | ------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------- |
| pull request | open, and its head is `commit` (or no commit was named) | open, and its head is another commit. `now` says whether `commit` is still on the branch | merged (with merge commit) or closed           |
| plan item    | `open` or `in_progress`                                 | `superseded`. `now` names the item that replaced it                                      | `done` or `cancelled`, with the closing reason |
| tag          | points at `commit` (or none was named)                  | points at another commit                                                                 | deleted, for an anchor that named a commit     |
| file         | content hash equals `sha256`                            | hash differs                                                                             | the path is gone                               |

- **`unverified` is a fourth verdict, by owner rule.** Lervo never passes a check it could not finish (`rule_71ba2fb3`). Reasons are `timeout`, `forge_unreachable`, `forge_unavailable` (no `gh`, or no credentials), and `ambiguous`. A missing credential is reported, not waited on: the plan, tag, and file checks still run.
- **A forge Lervo cannot use.** When `gh` is missing from the resident core's `PATH` or has no credentials, Lervo records one `anchor_forge_unavailable` item in `lervo application attention`, which names the cause and what clears it. The batch then says it once, in one line: `Pull requests were not checked: Lervo cannot reach GitHub here (see attention).` It does not repeat an `unverified` line per pull request.
- **The checks of an open pull request.** For an open pull request, `now` also carries `ci`: the checks of the anchor's `commit` when it names one, else of the head, as `headSha`, `checkCount`, `allCompleted`, and `conclusion` (`success` or `failure` once every check finished, else null). It is GitHub's status-check rollup, which counts check runs and commit statuses together, read with one more request. A commit with no checks yet has `checkCount` 0 and is not completed. A `ci_completed` wait (ADR-0695 part 2) is decided from it. The verdict does not change with it.
- **Location.** The types and the verdict logic live in `@lervo/repository-knowledge`, next to the plan ledger, which both the CLI and the knowledge runtime already depend on. Probes are ports: the plan ledger, git for tags and files, and a forge port for pull requests and issue numbers. The forge port's first implementation calls `gh` from `@lervo/repository-knowledge-runtime`. No provider adapter is involved.
- **Bounds.** At most 16 distinct anchors per call. Probes run concurrently, each with a 5-second limit and 10 seconds for the call. Every verdict, `unverified` included, is cached for 60 seconds in the process. So a GitHub outage costs 10 seconds once, not once per batch, and a batch for three agents at one turn end asks the forge once.
- **Finding anchors in a message.** Extraction is deterministic, as for ADR-0538 prompt anchors, and makes no provider call. The forge resolves what extraction cannot decide.
  - Pull requests:
    - `PR #N`, `pull request N`, or a `/pull/N` URL in this project's repository;
    - a bare `#N`, which the forge resolves. GitHub numbers issues and pull requests in one sequence, and `issues/N` carries a `pull_request` key exactly when N is a pull request. An issue anchors nothing. A forge that cannot answer makes it `unverified`.
  - A commit: a 7- to 40-character hex string in the same paragraph as exactly one pull request, as `head <sha>` or `` `<sha>` ``. It is the commit the message named, not a claimed head.
  - Plan items: `pli_<hex>` of 8 or more characters, resolved by unique prefix. A prefix that matches more than one item is `unverified` (`ambiguous`).
  - Tags: `v<major>.<minor>.<patch>`. A version string with no tag is dropped, not marked `closed`, because version strings show up in unrelated text.
  - File anchors are not extracted from messages. Memory entries carry them explicitly.

### 6. Receipts and answers

- **Receipts.** The batch is one delivered turn with one receipt per message. Each receipt keeps its own `mentionId`, sender, and depth, and they share the batch's `batchId`, `sessionId`, and digest. The batch's newest receipt carries the claim. The turn's end is routed once under that claim, and every other mention of the batch closes in the same write. So no message is routed twice and none is left open. Transcript recovery looks for a batch by its digest once, not once per receipt.
- **Answers.** The end of a batch turn answers each sender that waits for an answer. This is the existing "answers everyone still waiting" rule. Its depth is the largest of the batch's depths. A batch is `progress` only when every message in it is progress.

### 7. Events, privacy, and failure meaning

- `room.mention.delivered` gains an optional `batch`: `{ batchId, position, size }`. Older readers ignore it.
- `room.mention.failed` gains the code `held_text_unreadable` (section 2).
- A new `room.anchor.checked` event records, per batch, the anchors and their verdicts: kind, identifier, verdict, and reason when unverified. It holds no message text. A plan item ID, a file path, and a pull request number are already in the routing records' privacy class. A forge error message is reduced to a reason code.
- **Failure meaning.** A batch whose anchor check fails goes out within the limit, with each anchor marked `unverified` and its reason. The check never holds a delivery back past its limit, and it never marks an anchor `current` that it did not check.

## What changes for the session host

Nothing in Rust. The `waiting` queue, `room.delivered`, and `room.failed` stay as they are. The interface's reader (`apps/ade/src/features/conversation/model/delivered.ts`) learns the batch envelope, as `readEnvelope` does. Eren reviews it.

## Verification

- Router test: three mentions made while the target's turn runs produce no delivery until the turn ends. Then one delivery holds the three messages, newest first, with three receipts.
- Router test: a mention made while the batch's anchor check runs joins the batch. It never goes out alone ahead of it.
- Router test: with no output from the session for 20 minutes, held deliveries go out as a batch on another session's decoder answer, and the count line says the turn may still be running.
- Router test: the end of the batch turn answers each waiting sender once, and a second process claiming the same turn routes nothing.
- Restart test: held deliveries survive a core restart. They go out with each session's routed `decoder.open` answer, with their text read back from the sender's transcript. An idle session's batch is its own turn at load time; a busy session's batch carries the "may still be running" line. A batch whose anchor check outlasts the open's bound still goes with the open's answer, its anchors `unverified` (`timeout`); one whose read-back outlasts it goes with the next decoder answer. A message that cannot be read back arrives as the Lervo line, with `held_text_unreadable` recorded.
- Envelope tests: `readEnvelope` and the interface reader read a batch, and an older reader shows its newest message as the sender's. No batch reads as an owner's turn.
- Anchor tests per kind and verdict:
  - a force-pushed head (`moved`, the named commit is not on the branch);
  - a merged pull request (`closed`);
  - a bare `#N` that is an issue (no anchor);
  - a superseded plan item;
  - an ambiguous plan prefix;
  - a version string with no tag (dropped);
  - a forge timeout (`unverified`, then served from the cache).
- Replay of PR 865's timeline from GitHub: messages naming `944d43f17`, `ca773d257`, and `e8fb9354a`, delivered after `ca2f5721c`, are each marked as naming a commit that is not the head, with the current head in the `Waited:` block.

## Also in this stream

- **`pli_65d2e4dea` (answers lost on 2026-11-30).** PRs 797, 802, 805, 806, 809, 810, and 812 are merged. The implementation keeps their receipts and claims. The finding and its children are closed with those merge commits.
- **`pli_15857f49` (an answer crosses down only from the agent the report went to).** PR 870, before the batch work, because both touch `room-exchange.ts`.
- **`pli_ce613ec1` (a second session of one agent pushed to another session's branch).** See the next section. It is a finding, not part of this design.
- **Out of scope:** showing a queued mention in the ADE room (`pli_9ad378f3`, issue 751) and read receipts for the lead. Both need the `held` state this memo adds, and they follow it.

## Finding: a second session pushed to PR 865 (`pli_ce613ec1`)

What happened on 2026-12-01, from the sessions' transcripts and reflogs:

1. At 08:28:39Z, Yuna in the parent conversation `wsp_91cfa555` mentioned `@Orin` to review PR 865 at `d91cd4b92`. Orin had earlier reported up to Yuna from PR 867's sub-conversation. So the mention crossed down to Orin's session there as an answer, not as a new request.
2. Orin reviewed and mentioned `@Noel` in PR 867's conversation. That reached Noel's member session there, in worktree `noel-sidebar-footer-notices-in-one-line-13b3ae`.
3. At 08:29:42Z that session ran `git switch --detach origin/lervo/agent-memory-design`, committed `2b077161b` at 08:30:31Z, pushed it to PR 865's branch, and switched back.
4. Noel's session that owned PR 865, in worktree `noel-lervo-ade-orca-claude-ade-e08da9` on `noel/agent-memory-design`, was still active and stayed at `d91cd4b92`. Its local branch fell one commit behind the pull request. Until PR 865 merged at `2b077161b` at 08:35:49Z (merge commit `bf06749bd`), a force-push from it would have dropped that commit.

Two causes, each enough to need its own fix:

- **Why the request reached a second session.** A conversation gives each member its own session (ADR-0661), so one agent working in two conversations is by design. The request landed in the wrong one because of crossing: the next mention of a reporter by the agent it reported to crosses down as an answer, even when it is a new request about other work. PR 870 narrows crossing to the agent the report went to and to a reporter with no session in the parent. Orin's case still crosses under that rule. Judging whether a mention answers the report would mean judging meaning. The rule Lervo can check, which PR 873 implements: only a mention at the end of the turn that the report's own delivery started crosses down. A mention from any other turn stays in the parent, and the reporter joins there. Under it, Yuna's 08:28:39Z request, made in a turn Noel's message started, would have reached Orin in the parent conversation.
- **Why no lease stopped the push.** Claims cover the paths a conversation changes in its own worktree, and a committed change holds nothing (ADR-0679). Nothing claims a branch or a pull request. The second session's path claim was granted, because the first session had nothing uncommitted. The push wrote a ref that another live conversation's worktree tracks, and no check ran. A direction to review: the claim hook, which already reads `git` operands, treats `git push` to a ref, and a detached switch to `origin/<branch>`, as a claim on that branch. It refuses them while another conversation's worktree has the branch checked out or tracks it, and names that conversation. That covers what happened at 08:29Z, but not the push that loses work: a later non-fast-forward push from the worktree that owns the branch. So a non-fast-forward push is also refused when the remote holds commits pushed from another conversation's worktree, and the refusal names those commits. Like the ADR-0679 path claims, both refusals coordinate sessions and wait for no one's approval. Juno owns this half, in its own pull request after knowledge-store stage 2b. [ADE coordination](../ade-coordination.md), "Branch claims", specifies it.

Each half has its own pull request and review. This memo only records the finding.

## Decisions from review

The product owner decided both questions on 2026-12-01:

1. **"Followed by a later message" stays inside one conversation.** A sender who writes to the same agent in two conversations is not marked across them. Each conversation has its own context, so a later message in another conversation does not replace an earlier one here. A batch belongs to one target session and can hold messages from several conversations, so the mark is computed per sender and source conversation (Orin's review).
2. **A worst-case delay of 10 seconds is accepted.** Answering about a head that is gone costs more than waiting 10 seconds for the forge. When a check does not finish, the `Waited:` block says so, with the reason, before the count and the current state (section 3).
