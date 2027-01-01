<!-- lervo-release package="@lervo/cli" version="0.111.11" schema="1" -->

## What's changed

- A normalization answer that a stopped write cut off is replaced by the next one, so its document is not asked about every time.
- A reviewer is no longer called again when a result names a later merge of the default branch that already held the approved commit and brought only other approved work.
- A turn end no longer holds the next ones for minutes: Lervo asks Git about a result only with the commits approved for that work.
- Ask the owner's login shell for the tool PATH outside the background band, so a busy Mac no longer makes verification miss installed programs
- Generated knowledge files, hashes, and stored records no longer depend on the language of the terminal or process that made them.
- Inspect a repository again after its generated knowledge changed or went, or a document came due for review.
- Name the interval at which a running provider call looks at its sources again; the interval stays one second.
- Notice file changes that another watch swallowed
- One reserved turn settles stale documents one after another while its provider calls last, instead of stopping after the first.
- Record the event of an agent change that a stopped process left without one, at the next agent change.
- Record what a failed review call spent as unknown
- Record what each normalization call spends
- Say in the conversation list which sessions' work records the core has not read yet, so the app does not take a core that just started for one where nobody waits.
- Send the review of a normalized document only its source and its rewrite, and no longer the instructions and related documents, which were about 79% of its input.
- The background knowledge upkeep reads only the files that changed when it looks at a repository again, so it needs less processor time.
- When Lervo cannot list the files of a commit for its document check, its record now says whether Git ran out of time, Git failed and how, or Lervo itself failed.
