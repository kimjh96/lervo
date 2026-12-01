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

- The core already knows when a session's turn runs, from what it decoded ("Several sessions of one agent"). It already keeps pending deliveries in the routing state across restarts.
- A delivery the router makes for a session whose turn runs is kept in the routing state as `held` for that session. It is not handed to the session host.
- At that session's `turn_finished`, the decoder answer that routes the turn also takes every delivery held for it. Those become **one** delivery, the batch. A single held delivery is a batch of one, so its anchors are checked too.
- The session host's queue stays as it is. It still catches the race where the core believed the session idle and the session host had already started a turn, such as the owner speaking. That case is rare and needs no new protocol.
- A held delivery whose session never ends its turn is released by the existing settle points: decoder close or release, session exit, or the session's next delivery. It goes to the session host as an ordinary delivery. Nothing is held past `ROUTING_KEPT_MS`.

Why the core and not the session host:

- The anchor check needs the repository, the plan ledger, and the forge. Those are in the core, not in the session host.
- Receipts, owed answers, and depth are core records. Merging in the session host would need a second protocol for "one write, several deliveries".
- The session host stays provider-neutral and unchanged, apart from decoding a batch echo (section 4).

### 2. Newest first, current state first

The batch text, top to bottom:

1. A Lervo line: `N messages arrived while your last turn ran. Newest first. Where two conflict, the newer one holds.` When any anchor came back `unverified`, this line also says which check did not finish and why, such as `PR #865 was not checked: the forge did not answer in 10 seconds.`
2. **Current state**: one line per distinct anchor the messages name, from the anchor check (section 3). For example: `PR #865: open, head ca2f5721c (checked 08:23:10Z).` This comes before any message, so the agent reads what is true now before reading what was asked earlier.
3. Each message as its own block, newest first, opened by the existing first line (`[Lervo room] From <name> (<role>):` or `[Lervo room] Answer from ...`), followed by marks:
   - `sent 08:11:06Z`;
   - `followed by a later message from <name> above` when the same sender has a newer message in the batch. Lervo cannot tell from the text alone whether the later message replaces the earlier one. So it says only that the later one exists, and the header line says that the newer one holds;
   - `about PR #865 head e8fb9354a: moved, head is now ca2f5721c and e8fb9354a is no longer on the branch` for each anchor that moved or closed.
4. The recalled conversation, once for the whole batch, within the existing 8 turns and 16 KiB. Recall starts after the oldest message's own turn, so the messages are not repeated in it.

Acknowledgement-only messages are not dropped. Lervo cannot tell an acknowledgement from a short answer without judging meaning. In a batch, though, each one costs a few lines instead of a full turn.

### 3. One anchor check, shared with memory delivery

One function decides whether an anchor still names current state. Room batches use it first. ADR-0693 memory delivery reuses it unchanged.

```ts
type Anchor =
  | { kind: "pull_request"; repository: string; number: number; head?: string }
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

| Anchor       | `current`                                           | `moved`                                                                              | `closed`                                       |
| ------------ | --------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------- |
| pull request | open, and head equals `head` (or no head was named) | open, head differs. `now` says whether the old head is still in the branch's history | merged (with merge commit) or closed           |
| plan item    | `open` or `in_progress`                             | `superseded`. `now` names the item that replaced it                                  | `done` or `cancelled`, with the closing reason |
| tag          | points at `commit` (or none was named)              | points at another commit                                                             | deleted                                        |
| file         | content hash equals `sha256`                        | hash differs                                                                         | the path is gone                               |

- **`unverified` is a fourth verdict, by owner rule.** Lervo never passes a check it could not finish (`rule_71ba2fb3`). When the forge is unreachable, `gh` has no credentials, or a probe times out, the anchor is `unverified` with the reason. The batch then shows `PR #865: not checked (forge unreachable)`. A missing credential is reported, not waited on: the plan and file checks still run.
- **Location.** The types and the verdict logic live in `@lervo/repository-knowledge`, next to the plan ledger, which both the CLI and the knowledge runtime already depend on. Probes are ports: the plan ledger, git for tags and files, and a forge port for pull requests. The forge port's first implementation calls `gh` from `@lervo/repository-knowledge-runtime`. No provider adapter is involved.
- **Bounds.** At most 16 distinct anchors per call. Probes run concurrently, each with a 5-second limit and 10 seconds for the call. One verdict per anchor is cached for 60 seconds in the process, so a batch for three agents at one turn end asks the forge once. The check delays the batch's turn by at most the call's limit.
- **Finding anchors in a message.** Extraction is deterministic, as for ADR-0538 prompt anchors, and makes no provider call:
  - a pull request as `PR #N`, `pull request N`, or a `/pull/N` URL in this project's repository;
  - its head as a 7- to 40-character hex commit in the same paragraph as exactly one pull request, written as `head <sha>` or `` `<sha>` ``;
  - plan items as `pli_<hex>` of 8 or more characters, resolved by unique prefix;
  - tags as `v<major>.<minor>.<patch>`.
  - A bare `#N` names nothing, because it may be an issue. File anchors are not extracted from messages; memory entries carry them explicitly.

### 4. Receipts, answers, echoes

- **Receipts.** The batch is one delivered turn with one receipt per message. Each receipt keeps its own `mentionId`, sender, and depth, and they share the batch's `sessionId` and digest. The turn's end closes every mention in it under one claim, so no message is routed twice and none is left open.
- **Answers.** The end of a batch turn answers each sender that waits for an answer. This is the existing "answers everyone still waiting" rule, so no new rule is needed. Its depth is the largest of the batch's depths. A batch is `progress` only when every message in it is progress.
- **Echoes.** The decoder decodes the batch echo as one `peer_message` per block, newest first, preceded by one `lervo_notice` (`room_batch`, with the count). The interface's `user_message` reader already splits at a blank line before another `[Lervo room]` line. Because the batch's first message block keeps the existing first line, an older interface shows at least the newest message as its sender's.

### 5. Events, privacy, and failure meaning

- `room.mention.delivered` gains an optional `batch`: `{ batchId, position, size }`. Older readers ignore it.
- A new `room.anchor.checked` event records, per batch, the anchors and their verdicts: kind, identifier, verdict, and reason when unverified. It holds no message text. A plan item title, a file path, and a pull request number are already in the routing records' privacy class. A forge error message is reduced to a reason code.
- **Failure meaning.** A batch whose anchor check fails goes out on time, with each anchor marked `unverified` and its reason. The check never holds a delivery back past its limit, and it never marks an anchor `current` that it did not check.

## What changes for the session host

Only the echo decoding of a batch in the decoder, which is core code. The Rust `waiting` queue, `room.delivered`, and `room.failed` stay as they are. Eren reviews the echo shape for the interface reader.

## Verification

- Router test: three mentions made while the target's turn runs produce no delivery until the turn ends. Then one delivery holds the three messages, newest first, with three receipts.
- Router test: the end of the batch turn answers each waiting sender once, and a second process claiming the same turn routes nothing.
- Restart test: held deliveries survive a core restart and go out at the session's next turn end or settle point.
- Anchor tests per kind and verdict, including a force-pushed head (`moved`, old head not in history), a merged pull request (`closed`), a superseded plan item, and a forge timeout (`unverified`).
- Replay of PR 865's timeline from GitHub: messages naming `944d43f17`, `ca773d257`, and `e8fb9354a`, delivered after `ca2f5721c`, are each marked moved, with the current head first.

## Also in this stream

- **`pli_65d2e4dea` (answers lost on 2026-11-30).** PRs 797, 802, 805, 806, 809, 810, and 812 are merged. The memo's implementation keeps their receipts and claims. The finding and its children can close with those merge commits as evidence.
- **`pli_15857f49` (an answer crosses down only from the agent the report went to).** A held patch exists. It lands as its own small `fix(cli)` PR with its router test, before the batch work, because both touch `room-exchange.ts`.
- **Out of scope:** showing a queued mention in the ADE room (`pli_9ad378f3`, issue 751) and read receipts for the lead. Both need the `held` state this memo adds, and they follow it.

## Decisions from review

The product owner decided both questions on 2026-12-01:

1. **"Followed by a later message" stays inside one conversation.** A sender who writes to the same agent in two conversations is not marked across them. Each conversation has its own context, so a later message in another conversation does not replace an earlier one here.
2. **A worst-case delay of 10 seconds is accepted.** Answering about a head that is gone costs more than waiting 10 seconds for the forge. When a probe times out and an anchor is `unverified`, the batch's first line says so, with the reason, before the current state.
