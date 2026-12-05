# Agent memory capture

Status: `proposed`
As of: 2026-12-05

This page details what [ADR-0726](../../../decisions/knowledge/store/0726-let-each-agent-keep-what-it-learned-at-the-moment-it-learned-it.md) captures at each exchange: the work's state with the words exchanged, the agent's own entries, and how concurrent writers keep every update. No part of it calls an AI.

## The work's state

A session receives each of its open pieces of work as one current state, folded from the work ledger's `plan.work.changed` and `plan.item.*` events. Each event already names who made the change, when, and the record's new revision.

**The words exchanged are kept, not only the fact.** Today a work record says that a question was answered or that a reviewer found a problem, but not what was said: the room reads the sender's last message from the provider transcript at the moment of the exchange (`lastMessage` in `work-room-ports.ts`), hands it to the receiver, and keeps nothing. `result.messageDigest` exists in the event schema but is always written as `null` (`work-command.ts`).

- At each exchange (assigning, asking, answering, sending back, a verdict, a hand-over), Lervo stores the message it hands over once, content-addressed, in the project's host store under the Lervo home, never in the repository. The event carries its digest: `result.messageDigest` for a result or a verdict, and a new `messageDigest` on the change for the other causes, which needs a readers-first event schema step.
- The record itself still holds no prose, as ADR-0701 requires; it holds the digest. The receiver already receives this exact text today, so no one sees words they did not see before.
- The state shows, for each open piece of work, the latest message of each kind: the request, the latest question and its answer, the latest finding with its verdict, and the latest send-back, each with its sender and time and at most 600 characters. A longer message ends with `lervo work show <item-id>`, which prints the full texts and the history. An older message of the same kind is history, not state: each exchange overwrites what the state shows, so the state does not grow with the number of exchanges.
- Texts stay while the work is open and for 30 days after it closes, then are removed with a removal record that names their digests. A closed piece of work leaves every session's state at once.

## The agent's own entries

`--learned <text>` on `lervo work assign`, `ask`, `return`, and `done`, and on `lervo plan` changes, keeps what the agent learned, decided, or was corrected on. `lervo work done` and `lervo work return` with a fix require `--learned` or `--learned none`.

**Lervo chooses the subject, so entries join instead of scattering.**

- The entry's paths default to the files of the commit the command names, or `--path`.
- When the agent already has live entries whose paths overlap, the text joins the one with the largest overlap, as its new version; the others are named in the command's output.
- With no overlapping entry, a new subject is named from the paths' longest common directory, such as `apps/cli/src/work`, so the next entry on those files finds it.
- An entry with no paths, such as a fact about the host, must name an existing subject or give `--new-subject <name>`. The command lists the agent's subjects that share a word with it, so an agent sees a near match before it adds one.

**A new version replaces the subject's text, so it must start from what is there.** `--learned` gives the subject's whole new text. Its base is the version this session received: the delivered set already records each delivered entry's content hash. When the session never received the current version, the command keeps the work change, refuses only the entry, and prints the current text and the command that records it on that base. The agent rewrites it in the same turn. Paths that overlap an entry deliver its text before the files are read or changed, so this is rare.

**Filler is refused, and `none` is never penalized.** An entry is refused, with the reason, when:

- it is shorter than 40 characters;
- more than 60% of its words come from the work's title and finished-when condition, so it restates the record;
- it is only a commit, pull request, or plan reference;
- it equals the subject's current text.

`--learned none` is always accepted. The checks are lexical and deterministic. What they cannot catch shows in effect: `lervo agent memory report` gives each agent's share of `none`, its entries, and how many were acknowledged, and an entry delivered in 10 sessions and never acknowledged retires.

## Concurrent writers

One agent may run several sessions at once, and several agents share a piece of work.

- **Work state** is appended, never overwritten: each exchange is its own event with the record's revision, and message texts are content-addressed, so two exchanges at once are two events and the fold shows both.
- **Entries** are versioned items in the knowledge store, which has one writer and keeps every version in history (ADR-0687). Today its conflict rule, `decideKnowledgeWrite`, checks a write's base only for owner rules and rule profiles. An `agent_memory` write replaces the item in the order the writer receives it, so a second session's text replaces the first in what sessions receive. `recordAgentMemory` checks `expectedContentHash`, but before the write and outside the writer, so the check is not atomic.
- `agent_memory` writes therefore carry their base hash and are decided on it inside the writer, as rule profiles are.
- A write whose base moved is merged, not dropped. The writer stores one version that holds the current text and the new one, each with its session, marked `unmerged`. It is delivered with both texts and a line asking the agent to write them as one. The next write on that subject must name the version it merges, and only then does the mark clear.
- The same text written by two sessions is one version, as today.

## Tests

- An answer, a finding, and a send-back on one piece of work each appear in the next session's state with their sender and text; a second answer replaces the first in the state and stays in `lervo work show`.
- `--learned` on a commit touching files that an entry names joins that entry; on new files it creates a subject named from their common directory; with no paths and no `--new-subject`, it is refused with the near matches.
- A `--learned` text that restates the work's title, or is under 40 characters, is refused with its reason; `--learned none` is accepted.
- Two sessions write one subject from the same base at once: the result is one `unmerged` version holding both texts; across a run of concurrent writers, no write is lost.
