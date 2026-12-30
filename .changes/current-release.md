<!-- lervo-release package="@lervo/cli" version="0.111.5" schema="1" -->

## What's changed

- A question about a document whose linked summary changed now carries that change, a change over 16 KiB no longer keeps a document from being asked about, and a rejected no-change answer passes the reviewer's reason to the next question and to lervo knowledge freshness review
- After a file changes, the next lervo terminal status reads the documents and only the other files that changed. It takes about a third of the CPU time, and its answer does not change.
- After the decision comparison state was started again, a checkout asks again for its earlier records also when Git has removed the commit it had noted while it could not list them.
- An older statement of a dormant owner rule wakes it without the sentences a later rule replaced, and a rule that was replaced and then retired returns only for words newer than both.
- Ask about breaks of committed text in every checkout an agent left, tell those no call told, and review a correction in the commit the agent names.
- Background document checks now keep the answers they settled, so a document that was found right is not asked about again for the same change.
- Build output that closing a worktree carried out shares the 10 GiB bound on output tools can make again, instead of staying for 30 days without a bound
- Call an agent at once for another agent's result when only its own later steps are left under the record
- Count the work an agent gave before a background notification came inside its turn
- Decisions an agent has just written may use the whole day's comparison calls, and merged records are compared only while none of them waits.
- Judge a long turn from its first message: keep only the agent's lines of the transcript instead of its last 1 MiB.
- Lervo no longer denies a tool call for a promise that has a work record: the check of a promise reads the agent's records of every conversation, and a promise whose agent was brought a record since is asked again before the call is denied
- Let a knowledge cycle that got its turn work: the resident's own continuity check no longer takes the repository's lock from it, and a cycle kept out says by what.
- Read one agent's memory from rows kept beside the knowledge store, so lervo agent memory show and recall no longer read every agent's part of the ledger.
- Rules and memory a prompt's answer could not show, because it failed or came too late, come again with the next prompt
- Show long repository paths in a failed check's output instead of redacting them, and keep planned work whose title holds a secret, with a mark in its place
- Tell a summary change once with a background notice instead of losing it when the notice's own turn leaves a newer set.
