import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { NODE_BUNDLE_TARGET } from "../../shared/node-bundle-target.mjs";

/** The module that joins every command's usage. */
const USAGE_SOURCE = "apps/cli/src/cli-usage.ts";

/** Leaves each package outside the bundle, at the file its importer would load. */
const packagesInPlacePlugin = {
  name: "packages-in-place",
  setup(builder) {
    builder.onResolve(
      { filter: /^[^./]/ },
      async ({ path, importer, kind, resolveDir, pluginData }) => {
        if (kind === "entry-point" || pluginData?.inPlace === true) return undefined;
        if (isBuiltin(path)) return { path, external: true };
        const found = await builder.resolve(path, {
          importer,
          kind,
          resolveDir,
          pluginData: { inPlace: true },
        });
        return found.errors.length > 0
          ? { errors: found.errors }
          : { path: pathToFileURL(found.path).href, external: true };
      },
    );
  },
};

/**
 * The usage text as the CLI's sources give it now. The sources are bundled and run once, because a
 * text read from their compiled output would be an older one whenever `tsc` had not run.
 */
async function cliUsageFromSource(build, repositoryRoot) {
  const result = await build({
    absWorkingDir: repositoryRoot,
    bundle: true,
    entryPoints: [USAGE_SOURCE],
    format: "esm",
    logLevel: "silent",
    platform: "node",
    plugins: [packagesInPlacePlugin],
    target: NODE_BUNDLE_TARGET,
    write: false,
  });
  const directory = await mkdtemp(join(tmpdir(), "lervo-cli-usage-"));
  try {
    const module = join(directory, "cli-usage.mjs");
    await writeFile(module, result.outputFiles[0].contents);
    const { cliUsage } = await import(pathToFileURL(module).href);
    if (typeof cliUsage !== "string" || cliUsage.length === 0)
      throw new Error(`${USAGE_SOURCE} exports no usage text.`);
    return cliUsage;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/**
 * Puts the finished usage text in place of the module that joins it, so showing it loads no command
 * (ADR-1102).
 */
export async function cliUsageTextPlugin(build, repositoryRoot) {
  const cliUsage = await cliUsageFromSource(build, repositoryRoot);
  const source = resolve(repositoryRoot, USAGE_SOURCE);
  return {
    name: "cli-usage-text",
    setup(builder) {
      builder.onLoad({ filter: /cli-usage\.ts$/ }, ({ path }) =>
        path === source
          ? { contents: `export const cliUsage = ${JSON.stringify(cliUsage)};\n`, loader: "js" }
          : undefined,
      );
    },
  };
}
