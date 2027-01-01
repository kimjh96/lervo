# ADR-1105: Show an agent as working while any of its work runs

Status: `accepted`
Decision date: 2026-12-29
Related: [Lervo ADE agents](../../../../specifications/execution/product-surfaces/ade-agents.md) ("The sidebar"), [Lervo ADE rooms](../../../../specifications/execution/product-surfaces/ade-rooms.md) ("The working line"), [ADR-0730](../../../coordination/work-records/0730-let-an-agent-hand-lervo-a-wait-that-outlives-its-session.md), pli_c11f48b5, pli_3fcb0411, pli_e19d6d6a

## Context

The app showed an agent as working only while a turn ran. Work a provider reported after the turn showed as a faint, still ring and "In background". A command an agent handed Lervo with `lervo work wait --run` showed as nothing: neither the core's list nor the app's contract carried it. An agent that watched its checks for an hour looked at rest.

On 2026-12-29 the owner asked why handed waits and subagents did not show as working, then whether a monitor did, and then for one consistent rule that makes it clear whenever an agent is doing something.

What the records of this Mac say, from app 0.27.32's install on 2026-12-28 at 18:47Z until 2026-12-29 at 09:20Z, in 118 Claude Code transcripts:

- 41 subagents ran, all inside a turn, so none was left to show after one.
- 279 commands ran in the background, and 24 outlived their turn.
- No monitor ran. Claude Code 2.1.358 reports one as a `local_bash` task, so the app would have named it a command.
- The app records no ring it showed, so what the owner's screen showed is unknown.

## Decision

**An agent works while any of its work runs: a turn, anything its provider reports still running, and a command it handed Lervo.** Where nothing runs, it does not work. A time or a merge it waits for runs nothing, so the app shows what it waits for and until when.

1. One function, `workState` in `apps/ade/src/features/workspaces/model/session-work.ts`, answers `needsYou`, `working`, `waiting`, or nothing for a session. The agent list, a conversation's row, and the status line read it and judge nothing themselves. Needing the owner comes first, then work, then a wait.
2. It asks whether work runs, never which kind or which provider. A kind the app does not know is work.
3. All work has one look, the breathing blue ring and dot. The faint, still tone is gone. What kind of work runs, and since when, is in the list the status line opens.
4. The core sends the handed waits that hold with `workspace.list`, as `waits` on each session, from the looks it already takes at the work records.
5. What stops an agent's work asks the same question. The restart notice counts the agents whose turn or provider work a restart ends, each once, and says "Nothing stops" where only handed commands run, since those outlive the session. Lervo closes a finished sub-conversation by itself only once nothing runs in it, because the close would stop that work.
6. The adapter names a monitor from the `Monitor` tool call its task came from, since the provider's task does not say it.

## Alternatives

- **Keep the faint ring for work after a turn, and add handed commands to it.** It asks the owner to tell two strengths of one ring apart, and the difference, whether a turn runs, changes nothing the owner would do.
- **Show a wait for a time as working too.** Nothing runs then, and hours of a breathing ring would say otherwise.
- **Let the app read the work records.** The core reads them already; a second reader could disagree with it.

## Failure meaning and privacy

- `waits` holds an item ID, the record's title, the kind, and two times. It goes to the app over the core link and is written nowhere else. The app leaves it out of the list it keeps for the next launch.
- No `waits` field means that nothing is waited for, or that the core is from before the field. The app then shows the agent at rest. A core that has not read a project's records yet says so with `waitsUnread` on each of its sessions, and the app keeps showing the waits it knew. It shows each until its `until` at the latest, because nobody says meanwhile that a wait ended: one that ends sooner stays until the core has read the records or that time passes. Until pli_93691775 that case read as no wait too.
- A wait still open a minute after its time reads as due. The app never says that it is still to come.
- Work whose end was lost shows as working until the next report, and the list says "May have ended".
- A monitor that a subagent started, or that ran before the decoder opened, is named a command. It still shows as work.

## Consequences

- Both a core and an app from after this decision are needed to show a handed command or a wait.
- A ring can breathe for hours, for as long as a command or a monitor runs.
- A finished sub-conversation in which a command never ends stays in the sidebar, working, until the command ends or the owner removes the conversation.

## Verification

- `apps/ade/test/session-work.test.ts`: every kind of task, an unknown one included, and a handed command read as working in all three places; a time and a merge read as waiting.
- `apps/ade/test/status-line.test.ts`, `apps/ade/test/agent-list.test.ts`: the words and the list.
- `apps/cli/test/work-handed-waits.test.ts`, `packages/repository-knowledge/test/work-record-handed-wait.test.ts`: which waits hold, whose they are, that a change reports the list, and that a repository no longer served shows none.
- `apps/cli/test/core-link-resident-handlers.test.ts`, `apps/ade/test/workspaces.test.ts`: the waits reach the conversation list, and the list kept for the next launch leaves them out.
- `apps/ade/test/session-work.test.ts`, `apps/ade/test/subconversations.test.ts`: what a restart stops, and which sub-conversation closes.
- `packages/adapter-claude/test/hosted-background.test.ts`: a monitor's kind, from recorded lines of Claude Code.
- `apps/ade/scripts/check-status-line.mjs`, scene `tones`: the dot leaves its place for a wait and returns.
