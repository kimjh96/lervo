<!-- lervo-release package="@lervo/cli" version="0.87.0" schema="1" -->

## What's changed

- A conversation rebuilt from the provider's transcript keeps where each turn ended, so the ADE keeps a reply sent mid-turn inside its turn
- Agents keep what they learned with lervo work --learned; results and verdicts no longer write work-record memory.
- Hosted Claude sessions add the every-reply hook group when no settings file they merge runs it, so agent, web, skill, and MCP tool answers also end with the rules for every reply.
- Keep the words exchanged on each piece of work and show them in an agent's restored working state.
- Let an agent resume its own work after compaction and in new sessions, and stop writing and recalling conversation notes.
- Let whoever rule 2 sent a result up to take it with lervo work done, and stop telling that holder that leaving the result takes it.
- Narrow owner rules to pull requests, reviews, releases, and hand-overs; end every prompt and tool answer with the rules for every reply; and report a conversation language that disagrees with the policy.
- Put every owner rule for every action and the agent's owner instructions in a hosted Claude Code session's system prompt at each launch, resume included, and report a block above 4,000 characters or a Claude Code too old to take it.
- Read event schema 23 and, once a repository selects it, record at each turn's end which owner rules its written paths selected and whether the session held each one in full when it wrote.
- Read only a turn's own change event when learning practice from it, instead of the whole event log for every observed turn.
- Record the owner rules a hosted launch put in the session's system prompt with their own launch trigger from event schema 23, and count them apart in the turn summary.
- Refuse an event payload whose schema check throws, such as an entry with its own valueOf key, as invalid_payload with its cause, instead of an untyped error.
- Save a turn end that names two or more agents it handed work to, instead of refusing it as work_turn_unrecorded.
- Say where lervo work return or a second hand-over went when rule 2 sent it one step up, naming the agent and its conversation, instead of Gave back.
- Stop team activity and the knowledge worker's own records from waking a full cycle: queued terminal turns fall due in ten-minute batches, and only events that give a cycle work wake it.
- Warm a newly started context server once its quiet time has passed, even when the first check fires a moment early, instead of leaving it cold until the next one-minute interval.
