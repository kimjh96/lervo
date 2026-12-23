<!-- lervo-release package="@lervo/cli" version="0.105.8" schema="1" -->

## What's changed

- A launch records file kept aside keeps its restore note even when several files were set aside at the same moment.
- A turn-end rule check that no answer waits for ends after 90 seconds instead of 22.
- Carry the session host contract in which a conversation page names the newest change it holds; no command behaves differently
- Check a file a shell command wrote against the owner rules held when it was written, bring those rules back at the first tool call after a compaction, and read rule deliveries for the daily report from the knowledge store
- Continue knowledge maintenance when a repository returns to earlier content
- Finish a round of knowledge convergence stages before giving way to another repository, so a repository that keeps changing can still normalize its documents.
- Freshness suspicion sets that Lervo cannot read are reported as unknown and kept, never read as empty and replaced
- Knowledge maintenance no longer stops when it rewrites a document that it has yet to assess. It assesses the document by the bytes it wrote, so the documents after it are assessed too. A change from outside still stops the step.
- Knowledge queries search every current document in a repository, including ones added since knowledge was last compiled and long ones, and name any document they could not search with the reason
- Knowledge query moves a document that names only a parent folder up by no more than the share that folder narrows
- Record the knowledge link of a turn that ended without a Stop, so terminal coverage can show the owner rules it was given and named
- Report damaged launch records after the fact: how many conversations came back, which may be lost or that it is unknown, until lervo workspace sweep acknowledge. The owner no longer looks for missing conversations or removes files.
- Send a new result without a commit back to its worker, at most three times for each sender, instead of one step up.
- Settle every rule delivery with an observation: held calls are read from the transcript too, no delivery is lost to a limit or to a second hook, and one the transcript never passes is recorded as unknown after a day.
- Stop reading a subshell's closing parenthesis as part of a written file's name
- The knowledge host log says what each freshness preparation found, also while a backlog keeps the later freshness step waiting
- Unchecked freshness changes that Lervo cannot read are reported as unknown and as a gap, never as zero
