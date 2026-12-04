<!-- lervo-release package="@lervo/cli" version="0.83.0" schema="1" -->

## What's changed

- A review sent back with the reviewee's fix commit now counts that fix as new, so a second round of review problem and fix stays between reviewer and reviewee instead of climbing to the owner's list.
- A teammate's name followed by an accent mark is no longer taken as a mention of that teammate.
- A terminal Stop no longer starts a one-shot knowledge worker of about 1 GB while the host resident serves the checkout.
- Add the ADE review section to knowledge publication pull request bodies, so they follow the repository template with an exact N/A.
- Answer every refused lervo work and lervo workspace start or open command with one JSON error object when --json is given.
- Derive where each owner rule applies from its words, and deliver path-matched rules in full first without their frontmatter.
- Each team agent follows a persona from its role, and any default instructions the repository sets in .lervo/agent-defaults.json, until the owner gives their own; defaults are shown apart from the owner's words.
- Free a full workstream branch binding file from merged branches no worktree uses, and prune Lervo's own merged branches of ended conversations at core start, each restorable for 30 days.
- In a checkout that sets lervo.repositoryHooks, refuse an agent session's git push that skips Git's hooks (--no-verify, -c or --config-env core.hooksPath) at the Claude and Codex pre-tool hook, and show refused attempts as git_push_verify_skipped in the attention report.
- Keep stderr empty for lervo work --json in an unregistered linked worktree, and print the usage again after a text-mode workspace start or open command-line error.
- lervo agent instructions finds the owner's messages from a linked worktree, and gives every agent the same verdict for an instruction the owner gave to all of them.
- Lervo stores an owner's change to one clause of a rule as a replacement of that rule, when the new words state every changed clause; an amendment that changes anything else is still held.
- lervo work done --branch accepts a commit that the remote's copy of the branch holds, though local main lags behind
- Owner-rule capture keeps an owner's instruction for one agent on that agent, not as a rule for every agent
- Owner-rule capture keeps every message of a batch the budget holds back, so none expires before it is read
- Owner-rule capture names up to 256 rules and quotes them within 64 KiB, so a repository with more than 32 rules still captures
- Remove lervo work wait and its pull-request field: a turn that ends while commands or subagents it started still run now waits by itself. It stays with its worker without going up, the end of that work wakes the worker once, and rule 2 applies after 60 minutes.
- Share one repository scan across a knowledge worker cycle and stop freshness recovery events from failing every later cycle.
- Stop replacing the hook context server after a slow cached-base read, write the cached base again, drop lane warming and recorded warm events, log why a server exits, and load the hook runtime as ASCII.
- The ADE core no longer keeps each new conversation's repository snapshot cache in memory after writing it to disk.
- The host terminal runtime keeps every runtime directory when its pointer is replaced or removed during a publish, instead of failing
- The rule-change notice tells closed agent memory as memory, by its subject and why it stopped, never as an owner rule
- The session-host contract lets a room's lane follow an agent's session without keeping its provider running
- Two sessions changing different files in one folder no longer block each other: a shell glob claims the files it matches, and a conversation holds up to 10,000 files before claims widen to folders.
- When a turn's end that waited for its watcher is judged and a change made while it waited, such as the result its watcher gave, reached an agent its last words named, send that message's work_mentions line again so the ADE shows the name as backed instead of not sent.
- Where lervo.repositoryHooks is true, Lervo's Git hooks run the repository's own .lervo/hooks/<hook> after the knowledge gate lets the action run, so a repository keeps its own pre-push check beside Lervo's.
