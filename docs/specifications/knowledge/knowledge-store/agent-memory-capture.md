# Agent memory capture

Status: `proposed`
As of: 2026-12-05

This page details what [ADR-0726](../../../decisions/knowledge/store/0726-let-each-agent-keep-what-it-learned-at-the-moment-it-learned-it.md) captures at each exchange: the work's state with the words exchanged, the agent's own entries, and how concurrent writers keep every update. No part of it calls an AI.

## Resuming your own work

ADR-0726 ranks this first: after compaction or a new session, the agent continues the step it was on.

**What reaches a session today.** Every provider `SessionStart` (`startup`, `resume`, `clear`, `compact`) gets the base block from `terminal-degraded-context.ts`: the workstream's title and revision, and the line "Workstream freshness was not inspected; next actions, blockers, decisions, and approvals are not presented as current." A prompt adds the first next action, cut short (`terminal-compact-format.ts`), and up to six open work records. Nothing carries the last step, the last commands, or the background tasks the session had running. After compaction, only the provider's own summary holds them; after a new session, nothing does.

**The checkpoint.** At `PreCompact` and at each `Stop`, the hook writes one checkpoint per session, overwriting the last: the session's agent, its checkout, the trigger, and the provider's own last message. The hook reads no transcript, since transcript parsing belongs to the full CLI or the resident and never to the hook runtime (ADR-0542). It starts `lervo terminal checkpoint --session <id> --transcript <path>` detached through the installed CLI entry, as it starts the knowledge worker, and that command completes the checkpoint from the transcript's tail with no AI call. A compaction takes the provider seconds, so the completed checkpoint is normally there when the compacted session starts. When the entry is missing or not yet complete, the restored state shows the last message without the commands. The completed checkpoint holds:

- the agent's last message, at most 600 characters: at `Stop`, the one the hook gives, which is the turn's last word even when the transcript does not hold it yet;
- its last five commands, each at most 120 characters, with whether each succeeded, failed, or still ran;
- the commands it started in the background. The decoded transcript hides a background task's completion notice, so the checkpoint says it started them and asks the next session to check whether each still runs;
- the work records its last commands named.

A Codex session's transcript is not decoded here, so its checkpoint keeps only the last message its `Stop` hook gave. `PreCompact` is registered for Claude only.

**Whether a session is live.** One signal decides it everywhere: a session is live while its `SessionEnd` has not been recorded and its last checkpoint is under two hours old. A hosted session's `SessionEnd` hook marks its checkpoint ended; a later checkpoint of the same session, as on resume, makes it live again. A session that ended without `SessionEnd`, such as a crash, stops counting as live two hours after its last checkpoint.

**Readers first.** The installed CLI runs a repository's hooks, so `PreCompact` is registered in a repository's own `.claude/settings.json` only after a release that reads it is installed. Until then, hosted sessions written by that release add it themselves, and `lervo upgrade` adds it to a repository.

Checkpoints are private host state beside the launch records, never in the repository or the knowledge store. A checkpoint no session has written for 30 days is removed when the next one is written.

**The restored working state** comes first in every `SessionStart`, in its own 3,000-character share, before the base block and memory entries. Each section has its own part of that share and says how many lines it left out:

It is written to the agent as its own state and intent ("What you were doing", "You last ran", "Your next step"), never as a note from someone else, and opens with why the session starts: after compaction, on resume, or as a new session.

1. **What you were doing:** the checkpoint of the session being resumed, or else the newest checkpoint of the agent's ended sessions in this worktree. A live session's state is never resumed by another session; it is listed in 4 instead.
2. **Your plan:** the workstream's title, objective, every next step, blockers, and pending decisions. Instead of withholding them, Lervo checks the snapshot: when its `repositoryHead` is not the worktree's `HEAD`, or the agent's work records changed after its `updatedAt`, it is shown marked stale, followed by the commits and work changes since.
3. **Your open work:** each open piece of work in its current state, those waiting on this agent first.
4. **Your other live sessions:** what each last said and the work records it named, so the agent does not repeat their steps.
5. One line: "This is your own work. Continue from here without waiting to be told, unless a newer message says otherwise."

**In the conversation's language.** The restored state sits right before the agent writes again, and the text just before a progress line sets its language (ADR-0728, pli_8054b728). Its own words come from a fixed table in the language the repository's `.lervo/knowledge/policy.yaml` sets as `conversation.language`, next to `publication.language`. The owner's rule sets that value: in lervo, `rule_c57d6e8b` makes it `ko`. Lervo never guesses it from the transcript, so a notice or an English message cannot move it. Without the key, or with a policy that cannot be read, the words are English. The section is optional, and `en` and `ko` are its only values; an older CLI reads past it. The owner's rules themselves are not repeated in the block: ADR-0728 carries them in the session's system prompt. Text the agent or others wrote, such as its last message, the workstream, and work titles, stays as written.

After compaction, the provider continues the turn that was running, so the block lands where that turn resumes. In a new session, Lervo's first prompt is often only a delivery ("Lervo gives you this work again"); the restored state lets that turn continue the step instead of starting over.

**The workstream stays the agent's plan.** The agent still records it at the end of each terminal turn, as AGENTS.md requires. The checkpoint covers the steps between two such records, such as a compaction in the middle of a long turn.

## The work's state

A session receives each of its open pieces of work as one current state, folded from the work ledger's `plan.work.changed` and `plan.item.*` events. Each event already names who made the change, when, and the record's new revision.

**The words exchanged are kept, not only the fact.** A work record says that a question was answered or that a reviewer found a problem, but not what was said. The room hands the sender's last words to the receiver with each call. Until ADR-0726, it kept them only in its own memory (`TurnWords`, pli_51776478), so a restart lost them and no other process could read them.

- **What is kept.** When a turn ends, the room keeps its last words with each record the turn changed or reached, at the record's revision. These are the words its calls carry. It now also hands them to a private host store beside the launch records, `work-words/<item ID>.json`. Each entry holds the revision, the record's last change (`answered`, `problem`, `returned`, and so on, from the ledger's new `causes`), the agent, the time, and the words, at most 8,000 characters.
- **No event change.** The ledger and its events still hold no prose, as ADR-0700 and ADR-0701 require. The words are keyed by the record and revision that the event already carries, so no event schema step is needed. The receiver already gets these exact words, so no one sees words they did not see before.
- **Bounded by flow.** A record keeps its newest 8 exchanges, and the same agent's words at one revision are kept once. The oldest also leave while the file is over 128 KiB, the most a read accepts, since long Korean words take three bytes a character; a full file therefore never reads as empty. A record no exchange touched for 30 days loses its words, so a closed piece of work leaves the store a month after its last exchange.
- **What a session sees.** In the restored working state, each open piece of work is followed by its newest two exchanges. Each shows who spoke, what the change was, and when, in the conversation's language, with at most 300 characters of the words.
- **Never a turn end's failure.** A store write that fails leaves the calls their words in memory and the turn end unchanged.

## The agent's own entries

`--learned <text>` on `lervo work done`, `return`, and `ask` keeps what the agent learned, decided, or was corrected on. With it go `--learned-kind <result|decision|feedback>` (a result when the command names a commit, else a decision), `--learned-path <path>`, and one of `--learned-subject` or `--learned-new-subject`. A result given with `--commit` (`done` without `--approve` or `--problem`) and a fix sent back with `--commit` (`return`) need `--learned` or `--learned none`, refused before anything changes otherwise. A verdict and a requester's take need neither. The lesson is checked before the work changes: filler, its kind, its subject, an unseen lesson on the subject, the entry's bounds, and its evidence. A lesson that fails any of them refuses the whole command with `work_learned_not_kept`, changes no record, and says what to fix, so the same command run again keeps both the change and the lesson (pli_dcb45a59). A refusal for a lesson on the subject that this session had not seen shows that lesson's text and records it as shown, so the same command run again replaces it; `--learned-subject` may name one of the agent's resting lessons. The change is then made and the lesson written; a lesson another write made unkeepable meanwhile is said with its text and the command that keeps it, never dropped in silence. A change with more than 16 files names their directories instead, so a large commit never refuses its lesson. The room block's instructions name `--learned`, so every agent session is told. `lervo work done` no longer writes the `result` and verdict `feedback` entries of ADR-0701, because the record holds both.

**Lervo chooses the subject, so entries join instead of scattering.**

- The entry's paths default to the files of the commit the command names, or `--learned-path`.
- When the agent already has live entries whose paths overlap, the text joins the one with the largest overlap, as its new version. Only an entry whose subject Lervo named from paths (`subjectFrom: paths`, [who named the subject](agent-memory-entries.md#who-named-the-subject)) can be joined this way. A subject the agent named, such as `plan/where-verdicts-live`, keeps its text until a command names it with `--learned-subject`. An entry's paths, often globs over a whole package, say where it is delivered, not that a new text on those files is about the same thing. On 2026-12-07 a lesson on the memory report joined `plan/where-verdicts-live` through its globs and replaced its text (pli_16fa3fdf). The store records who named a subject, because its shape does not say: an agent may name a topic `apps/ade`, which looks like a directory of the lesson's files (Orin, #1381).
- With no overlapping entry, a new subject is named from the paths, with `subjectFrom: paths`, so the next entry on those files finds it. Each path counts only as far as its directory is a subject key: a file at the repository root names nothing, a directory such as `.changes` names nothing, and `apps/ade/src/ui/Popover` counts as `apps/ade/src/ui`. The subject is the longest common directory of the paths that name one, such as `apps/cli/src/work`, or the first such path's directory when they share none. A commit of `.changes/relint_….yaml` beside `packages/repository-knowledge/src` and `packages/repository-knowledge/test` is named `packages/repository-knowledge`. When no path names one, such as a commit of `README.md` and `AGENTS.md`, the lesson is refused before the work changes and the refusal names `--learned-new-subject <name>` and `--learned-subject`; before, Lervo named `.` or `.changes`, which the entry check refused only after the work changed (pli_cb221ec2). When the agent already has a subject of that name that it named itself, resting or live, the lesson is refused with the command that names it, `--learned-subject <it>` to write its whole new text or `--learned-new-subject <name>` for another topic, so a lesson on `apps/ade/src/a.ts` never joins a pathless topic the agent called `apps/ade/src`.
- An entry with no paths, such as a fact about the host, must name an existing subject with `--learned-subject` or give `--learned-new-subject <name>`. The command lists the agent's subjects that share a word with it, so an agent sees a near match before it adds one.

**A new version replaces the subject's text, so it starts from what the session saw.** `--learned` gives the subject's whole new text. Its base is the version this session saw: the delivered set records each delivered entry's content hash, and a command that shows the session an entry's whole text records that version as shown. A live entry the session did not see, or saw in an older version, is kept beside the new text, as [concurrent writers](#concurrent-writers) describe, and the reply shows every text. A dormant or held entry, or a commitment, on the subject is not delivered, so it cannot be kept beside: the command keeps the work change, refuses only the entry, and prints the current text and the command that records over it.

**Filler is refused, and `none` is never penalized.** An entry is refused, with the reason, when:

- it is shorter than 40 characters;
- more than 60% of its words come from the work's title and finished-when condition, so it restates the record;
- it is only a commit, pull request, or plan reference;

`--learned none` is always accepted. The checks are lexical and deterministic. What they cannot catch shows in effect: `lervo agent memory report` gives each agent's share of `none`, its entries, and how many were acknowledged, and an entry delivered in 10 sessions and never acknowledged retires.

## Concurrent writers

One agent may run several sessions at once, and several agents share a piece of work.

- **Work state** is appended, never overwritten: each exchange is its own event with the record's revision, and message texts are content-addressed, so two exchanges at once are two events and the fold shows both.
- **Entries** are versioned items in the knowledge store, which has one writer and keeps every version in history (ADR-0687). Its conflict rule, `decideKnowledgeWrite`, decides `agent_memory` writes on their base, as it does rule profiles: a write whose item changed after the version it names is rejected, and its author decides again on the current item. Nothing is checked outside the writer.
- A write carries the content hash it was built on. For `--learned` and `lervo agent memory record`, that is the version the session saw, delivered or shown; a session that saw none has an empty base.
- A text write whose base moved is kept, not dropped. `recordAgentMemory` rebuilds it on the current item as one version: the new text, and beside it, in `unmerged`, every current text that was not in the base, each with its kind, session digest, and time. Paths and evidence of both stay with it. The writer decides that version on the current item again, so a write that lands meanwhile is kept too. After 8 attempts the command fails visibly and records nothing.
- The version is delivered with every text and a line asking the agent to write them as one with `lervo agent memory record`. A record based on that version replaces it, and the mark clears. The command that kept the text prints every text and records the version as shown, so the agent's next record merges them.
- A lesson at `--learned` is about the work it ends, not a merge, so it replaces only the writing session's own text (`replaces: "own_text"`). A base with one text is the lesson the agent was shown, and is replaced. A base with texts kept beside holds several sessions' texts, and either session may write the next lesson: the lesson replaces the texts whose `sessionDigest` is its own session's, and every other text stays in `unmerged`, the version's own text included when another session wrote it, except one the lesson repeats. A session that wrote none of them, such as a third session or one recorded under the earlier `provider\0session` digest, replaces none, so the next merge writes them as one. If its base moved too, a carried text stays only while the current version still keeps it, so a text merged meanwhile does not come back. In #1243's real run on 2026-12-06, before this rule, eight lessons replaced a version their session had been shown with another session's text beside it, and each of those texts was lost ([measured](agent-memory-performance.md#two-live-sessions-of-one-agent)).
- A dormant or held entry, or a commitment, is not delivered, so a text written over it replaces it, and the earlier text stays in history.
- A writer that rewrites a state it read, such as the check against canon or a revert, is refused with `agent_memory_superseded` when its item moved, and reads it again.
- The same text written by two sessions is one version: a text already kept leaves the item as it is.

Two states carry this. `unmerged` on an entry is a list of at most 16 `{text, kind, sessionDigest, recordedAt}`, each text bounded and trimmed like the entry's own. It lives in the entry's content-addressed bytes, names a session only by its sha256 digest, and is absent when the entry has one text. A malformed list makes the entry malformed, so it is refused before any write. `memoryShown` in a session's delivery state maps an item to the content hash a command showed it, at most 64 items, in the same owner-only file as the delivered set. A mark that fails to save is not an error: the session's next write keeps both texts again.

## Tests

- An answer, a finding, and a send-back on one piece of work each appear in the next session's state with their sender and text; a second answer replaces the first in the state and stays in `lervo work show`.
- `--learned` on a commit touching files of an entry whose subject Lervo named from paths joins that entry, and never an entry on a subject the agent named, even one shaped like a directory of those files; on new files it creates a subject named from their common directory, marked `subjectFrom: paths`, and a release intent under `.changes` or a root file among them names nothing; on root files or `.changes` alone it is refused before the work changes, naming `--learned-new-subject`; on files whose common directory is a subject the agent named, it is refused with the command that names it; with no paths and no `--new-subject`, it is refused with the near matches.
- A later write without `subjectFrom`, or with a value the item was not created with, leaves the item's origin as it was; the once-per-checkout backfill marks exactly the items whose first version Lervo named from paths, as one store version, and a store moved meanwhile writes nothing.
- A `--learned` text that restates the work's title, or is under 40 characters, is refused with its reason; `--learned none` is accepted.
- Two sessions write one subject from the same base at once: the result is one `unmerged` version holding both texts; across a run of concurrent writers, no write is lost.
- A `--learned` lesson written on a version its session was shown keeps that version's `unmerged` texts, drops one it repeats, and does not bring back a text a merge took in meanwhile; a `lervo agent memory record` on the same version clears the mark.
- A compaction in the middle of a turn that pushed a branch and started a CI watch is followed by a `SessionStart` whose restored state names the push, the watch, and the next step; a new session of the same agent gets the same block; a snapshot older than `HEAD` is shown stale with the commits since, never withheld.
