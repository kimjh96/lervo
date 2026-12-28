# ADR-1029: Never normalize a document the store harvest refuses

Status: `accepted`
Decision date: 2026-12-27
Amends: [ADR-0594](../../maintenance/0594-keep-knowledge-publication-moving-and-apply-owner-rules-on-every-host.md) (owner rule documents join skill files as paths that normalization never chooses)

## Context

Under store authority, convergence works in a view, and harvest carries what it changed to the store or to a proposal. Harvest refuses owner rule documents under `docs/instructions/generated/`, because only the store's own writer changes a rule. Normalization did not know that. It kept its own list, which named only the skill folders, so it chose rule documents, spent a provider turn on each, and applied the result in the view. Harvest then skipped it, and the next base brought the old text back.

In one repository on the owner's Mac, with 0.106.6 installed, all four documents of the three batches applied on 2026-12-27 were rule documents, and none of them stayed. Of its 81 pending documents, 63 were rule documents that could never leave the queue.

## Decision

1. **One rule decides both.** `normalizationMayRewrite` in `packages/repository-knowledge/src/normalization-protected-paths.ts` says which paths normalization may rewrite. Selection, the pending count, lint, and harvest all ask it. Harvest keeps no list of its own.
2. **Owner rule documents are protected.** The rule names `docs/instructions/generated/` beside `.agents/skills`, `.claude/skills`, and `.codex/skills`. Such a path is never pending and never debt. A normalization record that names only protected paths is ignored.
3. **Harvest refuses `.codex/skills` too.** Its own list had left that folder out, so a change there would have become a proposal. It is now skipped as `knowledge_store_view_rule_effect`, like the other skill folders.

## States, privacy, and failure meaning

No event, state, or failure code is added. `knowledge_store_view_rule_effect` keeps its meaning. After this change, normalization no longer causes it.

## Consequences

- The pending count falls once without any document being rewritten. That fall is not progress and must be stated apart from documents that were applied and stayed.
- A rule keeps the words its writer stored. Rule documents that do not follow the document format stay as they are.
- A normalization record already stored for a rule document stays in the store and is ignored.

## Verification

- `packages/repository-knowledge-runtime/test/knowledge-store-view-classify.test.ts`: harvest refuses as a rule effect exactly the listed paths that normalization may not choose.
- `packages/repository-knowledge/test/document-tool-ownership.test.ts`: a rule document is never offered for normalization, and an ordinary document beside it is.
- `packages/repository-knowledge-runtime/test/normalization-protected-skill.test.ts`: a rule document as the only pending document does not hold the later stages.
- Read-only count over the two views on the owner's Mac, 2026-12-27: pending fell from 81 to 18 in the repository above and from 1,364 to 1,296 in Lervo's own. None of the remaining documents is one that harvest skips.
- After a release holds this change: at least one applied document in the repository above is still there in a later base. Not measured yet.
