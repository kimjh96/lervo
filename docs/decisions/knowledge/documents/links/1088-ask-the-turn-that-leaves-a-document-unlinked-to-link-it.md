# ADR-1088: Ask the turn that leaves a document unlinked to link it

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-0551](0551-measure-the-document-link-web-deterministically.md) (who connects an orphan, which its limits left open), [ADR-0716](../freshness/0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md) (section 4: what a turn end asks about)
Amended by: [ADR-1108](1108-give-the-documents-nothing-links-to-somebody.md) (who is asked about a document that was unlinked before, and where a reason to stand alone is kept)
Related: [ADR-0852](../../store/0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md) (this repository's own test for unlinked documents), [ADR-1069](1069-keep-what-the-links-and-names-of-documents-answer-in-the-relation-web-store.md) (where the links are kept)
Work record: `pli_5ff3b47d`

## Context

ADR-0551 counts the canonical documents that no other document links, and repository health shows the count. It left open who connects them, so nobody did. On 2026-12-29 the stores on the owner's Mac held 135 of 2,156 current documents in `lervo`, 33 of 436 in `argo`, 32 of 310 in `shiflo`, and 0 of 15 in `axli`.

Two causes show in the history of the commits that added them:

- **Nothing linked the document when it was added.** This holds for 27 of the 33 in `argo` and 25 of the 32 in `shiflo`. In `argo`, commits with an agent's trailer added 30 of the 33. `shiflo` writes no trailer, so who added its documents is unknown.
- **The document lost its links later.** In `lervo`, another Markdown file named 104 of the 135 when they were added.

The author knows where a document belongs while writing it. A count shown later to nobody in particular does not.

## Decision

1. **The turn that leaves a document unlinked is asked to link it.** At a managed session's `Stop`, Lervo looks at the documents the turn wrote and at those that a document it changed or deleted linked before: at the commit the turn started from, or when the stored relation web was last brought to the checkout. The second covers a link that an earlier turn wrote and nobody committed. It names each that is canonical and current and that no other document links now. The first `Stop` blocks once, in the same message as the other findings of ADR-0716.
2. **The agent has three answers.** It links the document from the one its reader starts at, retires it, or leaves it and says why it stands alone. Lervo writes no link itself: which document should lead there is a judgment about content.
3. **What is left goes to the next turn of the session, once.** The second `Stop` looks at the whole turn again. It takes out what the turn linked and adds what it wrote after the first one, such as a new page that links the document asked about and that nothing leads to. It asks nothing, so the session's next turn is told of what is left: in the first prompt that delivers the line, within 24 hours and until a newer turn end. The line names the checkout when the turn also worked in another one. When the store cannot be read, the prompt says so instead of saying nothing.
4. **After that, the next turn that writes the document is asked.** Decision 1 covers a document that was already unlinked, so one that a person or an unmanaged session committed gets the same question from the first managed turn that touches it.
5. **One checkout asks once for each document.** A turn end does not name again a document that a turn there was told of, by a block or by the line of decision 3, unless something linked the document in between. Told means named: a notice lists at most 8 documents and counts the rest, so a counted one was not told, and neither was one that only the second `Stop` found. The line of decision 3 lists those first. A turn that writes a document nobody was told of is asked, in whichever session. A reason for standing alone is therefore not asked for at every edit.
6. **It is no suspicion.** The document's text is not in doubt, and the edit belongs in another document. So the names stand beside the suspicions in the turn-end set, `confirm` does not answer them, a declaration of current sources does not wait for them, and the background stage spends no provider call on them.

`packages/repository-knowledge/src/document-unlinked-turn-end.ts` owns the question, `packages/repository-knowledge/src/document-unlinked-second-stop.ts` the second look, and `packages/repository-knowledge/src/link-web-store.ts` the answer, by the rule of `packages/repository-knowledge/src/document-link-web.ts` that health counts with.

## Rejected

- **Let the background stage add the links.** It edits the document it judges, but a link belongs in another one. Where it belongs does not follow from the folder: 92 of the 135 documents of this repository were decision records that a living document elsewhere had to link.
- **Refuse the commit.** ADR-0716 lets no document hold a commit, and agents often commit a document before the page that leads to it.
- **Name every unlinked document at every turn end.** A turn would answer for documents it never touched.

## What it costs

The turn end reads the start version of the Markdown files the turn changed, in one Git call, and asks the store about them. In a clone of this repository that took 18 ms (p95 32) for a turn that wrote 6 documents and 23 ms (p95 39) for 201, 24 runs each, at a load average of about 11. These are development measurements; the installed time is unknown.

A turn whose first `Stop` nothing else would block takes at least one more model step. Decision 5 bounds this: the 33 unlinked documents of `argo` were added over three months, so a question for each when it was added would have been at most 33 more blocks. Questions to later writers of a document come on top; how many is unknown.

## Limits

- A document that nobody links and nobody writes again gets no question here. [ADR-1108](1108-give-the-documents-nothing-links-to-somebody.md) says who is asked about it.
- The commits of people and unmanaged sessions raise no question when they are made.
- Another worktree asks again about a document that stands alone on purpose, once.
- The look at the second `Stop` can fail or pass its 2.5-second bound. It is then recorded as unchecked, the names of the first `Stop` stay, and the next turn may be told of a document that was linked meanwhile. The line says that Lervo looked before.
- A turn without a prepared context, such as one answered from the cached base, is not looked at, at either `Stop`. When the record of the turn cannot be read, the second `Stop` is recorded as unchecked at the step `turn_context`.
- One set keeps at most 64 names of each kind. A document past them is not told to the next turn, but the next turn that writes it is asked.
- The names of a block are recorded before it is sent. When the hook is cut off in between, a turn counts as told although it saw nothing.
- Damaged sets are read as unknown at every prompt until a turn end records something, which sets the damaged file aside.
- When the mark that a prompt told the documents cannot be written, the hook says `prompt_mark_not_recorded` on its error output, or in the host's log after a served answer, and the next prompt tells them again.
- The stored web keeps one state. When health or a command brings it to the checkout after the turn took an uncommitted link and before its `Stop`, that link is no longer known.
- "Once for each document" lasts as long as the set that named it. The store keeps 512 sets. On 2026-12-29 the oldest without a suspicion was 96 hours old in `lervo` and 108 in `axli`, so an edit after about four days can bring the question again.
- Links in HTML, `<page.md>`, a link whose text runs over two lines, and any past the 512th of a document are not read, here or in health. A document that only such a link reaches is named wrongly. None of the 200 documents unlinked on 2026-12-29 in `lervo`, `argo`, and `shiflo` was one.
- A link that a merge commit removed while its conflict was resolved is not the turn's, because a merge counts for none of its paths.
- How many agents link the document they are asked about is unknown until the installed product has run it.

## State, privacy, and failure meaning

- A turn-end set gains `unlinkedDocuments`, the documents a turn was told of, and `unlinkedUntoldDocuments`, those it was not. Each holds at most 64 repository paths and no text. `unlinkedToldAt` is when a delivered prompt told the next turn; the untold names that the line listed join the told ones then, and the others leave the set. An earlier release ignores all three. A set that only the second `Stop` recorded names no checked commit, so the resident still checks those of the turn.
- When Git or the store cannot answer, at either `Stop`, the turn end is recorded as unchecked with `check_failed` at the step `links`, never as a turn that left nothing. When the second one cannot be recorded either, its hook says `unlinked_look_not_recorded` with the failure on its error output, and the turn ends. It says the same when it cannot find the repository. A prompt that cannot read the sets says `freshness_turn_delta_unread` with the failure. No event is added.

## Verification

- `packages/repository-knowledge/test/document-unlinked-turn-end.test.ts` covers new documents, links lost by an edit, a deletion, or a superseded status, documents that were historical before, asking once, a link nobody committed, documents written after the first `Stop`, asking about those until a turn was told, more documents than a notice lists, a web brought to the edit before the `Stop`, a second look past its bound or without a web, telling one turn only, the checkout in the line, and a web or Git that cannot be read.
- `apps/cli/test/terminal-freshness-turn-end.test.ts` covers the first `Stop`, the second as the hook answers it, one that can neither look nor record that, the prompt that delivers the line, and one that cannot read the sets.
