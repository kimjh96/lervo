import { foldRulesDigest } from "./fold-rules-digest.mjs";

/**
 * What decides the rows a work ledger fold holds: the fold and the maps it keeps, the events it
 * reads, and the form its rows are written and read in. What these reach joins the digest by
 * itself, so no version is raised by hand.
 */
const FOLD_RULES = [
  'export { EMPTY_WORK_LEDGER, foldWorkLedger } from "./packages/repository-knowledge/dist/work-record.js";',
  'export { workLedgerChanges, workLedgerOver } from "./packages/repository-knowledge/dist/work-ledger-kept.js";',
  'export { PLAN_LEDGER_ITEM_EVENT_TYPES } from "./packages/repository-knowledge/dist/plan-ledger.js";',
  'export { WORK_LEDGER_FOLDED_EVENT_TYPES } from "./packages/repository-knowledge-runtime/dist/work-ledger-fold-events.js";',
  'export { WorkLedgerFoldRows } from "./packages/repository-knowledge-runtime/dist/work-ledger-fold-rows.js";',
];

/** The name `work-ledger-read.ts` reads the digest under. */
const FOLD_RULES_DEFINE = "__LERVO_WORK_LEDGER_FOLD_RULES__";

/**
 * The esbuild define that tells a bundle which work ledger fold rules it holds. The CLI and the
 * terminal hook of one build, and releases whose rules are the same, get the same digest and so
 * read and keep one fold (ADR-1104).
 */
export async function workLedgerFoldRulesDefine(build, repositoryRoot) {
  const digest = await foldRulesDigest(build, repositoryRoot, {
    contents: FOLD_RULES.join("\n"),
    // The rows module names the fold's own modules through their package, whose index reaches every
    // other module; they are bundled above from their files instead.
    external: ["@lervo/*"],
  });
  return { [FOLD_RULES_DEFINE]: JSON.stringify(digest) };
}
