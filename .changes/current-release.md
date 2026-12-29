<!-- lervo-release package="@lervo/cli" version="0.111.1" schema="1" -->

## What's changed

- A notice about a stopped rule correction now names whole rules and counts the rest, and a subagent start that could not deliver knowledge says so.
- A start after a compaction has room for twice as many rules, so fewer calls are held and sent again; the last part says when more are to come.
- Ask the turn that writes a canonical document, or takes its last link, to link it when no other document does.
- Open only the asking agent's texts in lervo agent memory show and recall, and keep an item its agent's when recall reads an older text
- Planning an upgrade or a knowledge migration no longer creates an event store in a repository that has none, also when the owner holds that repository.
