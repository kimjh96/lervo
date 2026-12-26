import { createHash } from "node:crypto";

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
  const result = await build({
    absWorkingDir: repositoryRoot,
    bundle: true,
    format: "esm",
    legalComments: "none",
    logLevel: "silent",
    mainFields: ["module", "main"],
    minify: true,
    platform: "node",
    stdin: {
      contents: FOLD_RULE_MODULES.map((path) => `export * from ${JSON.stringify(path)};`).join(
        "\n",
      ),
      loader: "js",
      resolveDir: repositoryRoot,
    },
    target: "node22.13",
    write: false,
  });
  const digest = createHash("sha256").update(result.outputFiles[0].contents).digest("hex");
  return { [FOLD_RULES_DEFINE]: JSON.stringify(`sha256:${digest}`) };
}
