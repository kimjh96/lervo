<!-- lervo-release package="@lervo/cli" version="0.105.18" schema="1" -->

## What's changed

- A project keeps owner rules and gets knowledge upkeep from its start, without a separate move command; its files stay unchanged.
- Background upkeep and lervo migrate knowledge now build the same generated knowledge files from the same repository state, and the inventory no longer lists execution events.
- Bring the owner rules for a commit made in another checkout of the project before it runs
- Give each subagent the owner rules its own context lacks, instead of counting what its session received.
- Keep a document judgment when a folder it only links gains files, and stop reading machine paths in links as removed files.
- Keep settled document suspicions settled when the store drops old sets, and count the open ones it loses
- Knowledge upkeep runs in a project whose default branch does not hold the Lervo setup yet: it starts from the branch the setup is on, and names the missing setup when no branch holds it.
- Make the Git hooks' document check start faster: it loads only its own code and lists the staged files once.
- Name an abandoned Git index lock even while unrelated Git processes run, by asking which program has the lock open.
- Start background knowledge upkeep with a host's first project, and stop it on the whole host when its policy is revoked.
- Start the decision comparison state again when its pages are damaged behind an intact header, and say so.
- State the newer measured error beside confirmed owner rule breaks: 42 of 65 confirmations under 20 rules were wrong
- The automatic first knowledge build no longer overwrites a generated page that a person edited; it leaves the page and names the command that keeps a copy.
