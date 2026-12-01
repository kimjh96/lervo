<!-- lervo-release package="@lervo/cli" version="0.79.0" schema="1" -->

## What's changed

- A newly hired agent's first mention starts its session instead of resuming one Claude Code never had, which failed every turn while it showed as working; opening such a conversation waits for the first message
- Knowledge store: a write whose rule profile changed since its base is decided again, intake plans against the store's rules, and a rule whose profile cannot be read is reported unreadable instead of delivered.
- Knowledge writers follow the project's knowledge authority: in store mode, owner rules publish with their profile and events, skills and freshness proposals go to the store, convergence waits, and an older clone holds rules until it upgrades.
- Knowledge: add an anchor check, not yet called, that tells whether a pull request head, plan item, tag, or file is current, moved, or closed.
- Knowledge: add the live probes, not yet called, that the anchor check reads pull requests, tags, plan items, and files through.
- Rooms: a report or answer that crosses between conversations is recorded as a mention of the conversation it goes to, with its receipt, claim, and note.
- Rooms: add the waited batch text and its reader, not yet sent, that turns a busy agent's waiting messages into one turn newest first.
- Rooms: only the turn that a sub-conversation's report started answers it below; a new request to the reporter stays in the conversation where it was asked.
- Rule lifecycle: a byte change to an owner rule that no owner wrote, such as formatting or a migration import, moves only its scope; a dormant rule stays dormant and a weight Lervo raised stays.
