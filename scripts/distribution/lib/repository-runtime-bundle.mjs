import {
  repositoryRuntimeValidationPlugin,
  buildRepositoryRuntimeValidators,
} from "./repository-runtime-validation.mjs";
import { writeRepositoryRuntimeInventory } from "./repository-runtime-inventory.mjs";
import { resolve } from "node:path";
import { nodeSqliteBundlePlugin } from "./node-sqlite-bundle.mjs";
import { knowledgeLedgerFoldRulesDefine } from "./knowledge-ledger-fold-rules.mjs";
import { workLedgerFoldRulesDefine } from "./work-ledger-fold-rules.mjs";

/** The member `dist/bin.js` loads for `lervo knowledge gate`, in place of the whole runtime. */
const KNOWLEDGE_GATE_MEMBER = "repository-runtime-knowledge-gate.js";
/** An import that pulls the CLI in passes this; raise it only with a measured gate time. */
const KNOWLEDGE_GATE_MEMBER_MAXIMUM_BYTES = 3 * 1024 * 1024;

/** What every bundle of this runtime shares, whichever entry it starts from. */
function runtimeBundleOptions(repositoryRoot, defines) {
  return {
    absWorkingDir: repositoryRoot,
    bundle: true,
    define: defines,
    banner: {
      js: 'import { createRequire as __lervoCreateRequire } from "node:module"; var require = __lervoCreateRequire(import.meta.url);',
    },
    external: ["@anthropic-ai/claude-agent-sdk"],
    format: "esm",
    legalComments: "none",
    logLevel: "silent",
    mainFields: ["module", "main"],
    metafile: true,
    platform: "node",
    plugins: [repositoryRuntimeValidationPlugin(repositoryRoot), nodeSqliteBundlePlugin],
    target: "node22.13",
  };
}

/**
 * The Git hooks' gate, bundled alone and minified. A hook waits two seconds for it, and most of
 * that went to loading every other command (pli_a46381fb). A chunk shared with the runtime would
 * hold what any command uses of each module, several times the gate's own code, so the gate's
 * code is written twice.
 */
async function buildKnowledgeGateMember(build, repositoryRoot, outputDirectory, defines) {
  const outfile = resolve(outputDirectory, KNOWLEDGE_GATE_MEMBER);
  const result = await build({
    ...runtimeBundleOptions(repositoryRoot, defines),
    entryPoints: ["apps/cli/src/knowledge-gate-entry.ts"],
    outfile,
    minify: true,
  });
  const [output] = Object.values(result.metafile.outputs);
  if (output.bytes > KNOWLEDGE_GATE_MEMBER_MAXIMUM_BYTES)
    throw new Error(
      `dist/${KNOWLEDGE_GATE_MEMBER} is ${output.bytes} bytes, above its ${KNOWLEDGE_GATE_MEMBER_MAXIMUM_BYTES}-byte bound.`,
    );
  return result;
}

/**
 * One internal application module owns the CLI/Node implementation and admitted context ports.
 * `validators` is the result of `buildRepositoryRuntimeValidators` when the caller already wrote
 * the members, so one build writes them once.
 */
export async function buildRepositoryRuntime(
  build,
  repositoryRoot,
  outputDirectory,
  includeCli,
  normalizeGeneratedTextFile,
  { defines = {}, validators } = {},
) {
  // The entrypoint plugin below points `./entry.js` and `./main.js` here, so this module stands in
  // for each whole module: a name an entrypoint imports is never missing at run time.
  const exports = [
    'export * from "../../apps/node-runtime/src/entry.ts";',
    'export { prepareRepositoryQualityContext, withRepositoryQualityObservation, verifyRepositoryContextOutcome, recordContextQualityVerification } from "@lervo/repository-context";',
    'export { canonicalHash } from "@lervo/search";',
    'export { openProjectStorage } from "@lervo/project-storage";',
    'export { inspectEventWriterCoordinate } from "@lervo/project";',
  ];
  if (includeCli) exports.push('export * from "./src/main.ts";');
  const runtimeDefines = {
    ...defines,
    ...(await knowledgeLedgerFoldRulesDefine(build, repositoryRoot)),
    ...(await workLedgerFoldRulesDefine(build, repositoryRoot)),
  };
  const members =
    validators ?? (await buildRepositoryRuntimeValidators(build, repositoryRoot, outputDirectory));
  const gate = includeCli
    ? [await buildKnowledgeGateMember(build, repositoryRoot, outputDirectory, runtimeDefines)]
    : [];
  const result = await build({
    ...runtimeBundleOptions(repositoryRoot, runtimeDefines),
    stdin: {
      contents: exports.join("\n"),
      resolveDir: resolve(repositoryRoot, "apps/cli"),
      sourcefile: "repository-runtime-entry.mjs",
      loader: "js",
    },
    outfile: resolve(outputDirectory, "repository-runtime.js"),
  });
  result.metafile = mergeRepositoryRuntimeMetadata(
    [members.metafile, ...gate.map(({ metafile }) => metafile)],
    result.metafile,
  );
  await writeRepositoryRuntimeInventory(
    repositoryRoot,
    outputDirectory,
    result.metafile,
    normalizeGeneratedTextFile,
  );
  return result;
}

/** Entrypoints retain process ownership; implementation imports resolve to the shipped module. */
export const repositoryRuntimeEntrypointPlugin = {
  name: "repository-runtime-entrypoint",
  setup(builder) {
    builder.onResolve({ filter: /^\.\/(main|entry|knowledge-gate-entry)\.js$/ }, (args) => {
      const importer = args.importer.replaceAll("\\", "/");
      if (args.path === "./knowledge-gate-entry.js" && importer.endsWith("/apps/cli/src/bin.ts"))
        return { path: `./${KNOWLEDGE_GATE_MEMBER}`, external: true };
      if (
        (args.path === "./main.js" && importer.endsWith("/apps/cli/src/bin.ts")) ||
        (args.path === "./entry.js" && importer.endsWith("/apps/node-runtime/src/bin.ts"))
      )
        return { path: "./repository-runtime.js", external: true };
    });
  },
};

export function mergeRepositoryRuntimeMetadata(entrypoints, runtime) {
  return {
    inputs: Object.assign({}, ...entrypoints.map((entry) => entry.inputs), runtime.inputs),
    outputs: Object.assign({}, ...entrypoints.map((entry) => entry.outputs), runtime.outputs),
  };
}
