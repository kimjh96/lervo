import { foldRulesDigest } from "./fold-rules-digest.mjs";

/**
 * The modules that decide what a knowledge ledger fold holds: the fold, and the ledger rules it
 * applies, whose list of event types is what a fold reads. What they import joins the digest by
 * itself.
 */
const FOLD_RULE_MODULES = [
  "./packages/repository-knowledge/dist/knowledge-store-fold.js",
  "./packages/repository-knowledge/dist/knowledge-store-ledger.js",
];

/** The name `knowledge-store-fold-file.ts` reads the digest under. */
const FOLD_RULES_DEFINE = "__LERVO_KNOWLEDGE_LEDGER_FOLD_RULES__";

/**
 * The esbuild define that tells a bundle which fold rules it holds: a digest of the code the fold
 * modules bundle to, with everything they reach. Bundles of one build, and releases whose rules are
 * the same, get the same digest and so fold on from one kept fold (ADR-1017).
 */
export async function knowledgeLedgerFoldRulesDefine(build, repositoryRoot) {
  const digest = await foldRulesDigest(build, repositoryRoot, {
    contents: FOLD_RULE_MODULES.map((path) => `export * from ${JSON.stringify(path)};`).join("\n"),
  });
  return { [FOLD_RULES_DEFINE]: JSON.stringify(digest) };
}
