<!-- lervo-release package="@lervo/cli" version="0.105.20" schema="1" -->

## What's changed

- Background capture of owner words also reads what the owner said to the same agent just before, so a rule keeps its subject
- Background knowledge maintenance now finishes in a repository whose first layout plan changes more than 128 files, instead of stopping at every cycle.
- Background knowledge upkeep goes on past a document whose answers Lervo refuses, and double brackets shown as code no longer count as a wiki link.
- Background knowledge upkeep: lervo project add says it started, its notice is always kept, a cut start leaves no files, and an unreadable project folder is named with its reason
- Bring a conversation worktree's claim handler to the host launcher whenever a session there opens or is joined, so writes in a worktree started during an upgrade no longer start the whole CLI each time.
- Check agent memory against owner rules with calls of its own, up to eight a cycle, and ask first about the entries whose text reaches agents.
- Hold no turn, deny no tool call, and raise no rule's weight for an owner rule that has ended.
- Read the owner's earlier messages before writing or checking an owner rule, so a registered rule keeps the subject the owner was talking about.
- Start knowledge upkeep from the pull request base when the checked-out default branch is behind and lacks the Lervo setup, and say to pull when origin already has it.
- Stop counting an admitted provider CLI as available after its file was replaced by one that gives no version
- Tell an agent why its command was ended when the command took more than half of the computer's memory
