<!-- lervo-release package="@lervo/cli" version="0.105.18" schema="1" -->

## What's changed

- A Mac with no admitted AI provider again reports provider_unavailable for a document that waits for classification, instead of promising background classification.
- A project keeps owner rules and gets knowledge upkeep from its start, without a separate move command; its files stay unchanged.
- A stored owner rule that misstates the owner's words can be corrected from the words kept beside it, however long ago the owner said them.
- Background upkeep and lervo migrate knowledge now build the same generated knowledge files from the same repository state, and the inventory no longer lists execution events.
- Bring the owner rules for a commit made in another checkout of the project before it runs
- Count what a held turn and a denied tool call each sent back for a broken owner rule, and what followed
- Deciding where an owner rule applies now also sees the repository's test files, so rules that govern tests are left out of fewer of them.
- Give each subagent the owner rules its own context lacks, instead of counting what its session received.
- Keep a document judgment when a folder it only links gains files, and stop reading machine paths in links as removed files.
- Keep settled document suspicions settled when the store drops old sets, and count the open ones it loses
- Knowledge upkeep runs in a project whose default branch does not hold the Lervo setup yet: it starts from the branch the setup is on, and names the missing setup when no branch holds it.
- lervo upgrade --apply starts background knowledge upkeep on a host that has projects and no knowledge policy; a policy that exists or was turned off stays as it is.
- Make the Git hooks' document check start faster: it loads only its own code and lists the staged files once.
- Name an abandoned Git index lock even while unrelated Git processes run, by asking which program has the lock open.
- Start a rotated session under an ID the provider does not hold yet, and write down every transcript Lervo removes
- Start background knowledge upkeep with a host's first project, and stop it on the whole host when its policy is revoked.
- Start the decision comparison state again when its pages are damaged behind an intact header, and say so.
- State the newer measured error beside confirmed owner rule breaks: 42 of 65 confirmations under 20 rules were wrong
- The automatic first knowledge build no longer overwrites a generated page that a person edited; it leaves the page and names the command that keeps a copy.
