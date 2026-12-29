import { buildTerminalRuntime } from "./build-terminal-runtime.mjs";
import { buildRepositoryRuntimeValidators } from "../../../scripts/distribution/lib/repository-runtime-validation.mjs";
import {
  buildRepositoryRuntime,
  repositoryRuntimeEntrypointPlugin,
  mergeRepositoryRuntimeMetadata,
} from "../../../scripts/distribution/lib/repository-runtime-bundle.mjs";
import { verifySchemaValidatorArtifact } from "../../../scripts/shared/schema-validator-artifact.mjs";
import { NODE_BUNDLE_TARGET } from "../../../scripts/shared/node-bundle-target.mjs";
import { chmod, mkdir, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { build } from "esbuild";

import { nodeSqliteBundlePlugin } from "../../../scripts/distribution/lib/node-sqlite-bundle.mjs";
import { normalizeGeneratedTextFile } from "../../../scripts/quality/lib/generated-text.mjs";
import { CLI_ENTRY_MAXIMUM_BYTES } from "./wait-runner-budget.mjs";

const cliRoot = resolve(import.meta.dirname, "..");
const repositoryRoot = resolve(cliRoot, "../..");
const outputDirectory = resolve(cliRoot, "dist");

await verifySchemaValidatorArtifact(repositoryRoot);
await mkdir(outputDirectory, { recursive: true });

// The terminal runtime and the shared runtime load the same validator members (ADR-0857).
const validators = await buildRepositoryRuntimeValidators(build, repositoryRoot, outputDirectory);
const terminal = await buildTerminalRuntime({ repositoryRoot, cliRoot, outputDirectory });
const runtimeDefines = {
  __LERVO_TERMINAL_RUNTIME_HASH__: JSON.stringify(terminal.contentHash),
  __LERVO_TERMINAL_RUNTIME_MEMBERS__: JSON.stringify(terminal.members),
};

const runtime = await buildRepositoryRuntime(
  build,
  repositoryRoot,
  outputDirectory,
  true,
  normalizeGeneratedTextFile,
  { defines: runtimeDefines, validators },
);

const result = await build({
  absWorkingDir: repositoryRoot,
  entryPoints: ["apps/cli/src/bin.ts"],
  outfile: "apps/cli/dist/bin.js",
  bundle: true,
  define: runtimeDefines,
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
  plugins: [repositoryRuntimeEntrypointPlugin, nodeSqliteBundlePlugin],
  target: NODE_BUNDLE_TARGET,
});

const nodeResult = await build({
  absWorkingDir: repositoryRoot,
  entryPoints: ["apps/node-runtime/src/bin.ts"],
  define: runtimeDefines,
  outfile: "apps/cli/dist/node-runtime.js",
  bundle: true,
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
  plugins: [repositoryRuntimeEntrypointPlugin, nodeSqliteBundlePlugin],
  target: NODE_BUNDLE_TARGET,
});

await Promise.all(
  ["bin.js", "node-runtime.js", "terminal-hook.js", "repository-runtime.js"].map((fileName) =>
    normalizeGeneratedTextFile(resolve(outputDirectory, fileName)),
  ),
);
await chmod(resolve(outputDirectory, "node-runtime.js"), 0o755);

// A wait's runner runs in the entry for up to a day per wait (pli_0a33418a), so the entry stays thin.
const entryBytes = (await stat(resolve(outputDirectory, "bin.js"))).size;
if (entryBytes > CLI_ENTRY_MAXIMUM_BYTES)
  throw new Error(
    `dist/bin.js is ${entryBytes} bytes, above its ${CLI_ENTRY_MAXIMUM_BYTES}-byte bound.`,
  );

await writeFile(
  resolve(outputDirectory, "bin.metafile.json"),
  `${JSON.stringify(mergeRepositoryRuntimeMetadata([result.metafile, nodeResult.metafile, terminal.metafile], runtime.metafile), null, 2)}\n`,
  "utf8",
);
