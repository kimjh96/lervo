import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** The module that joins every command's usage, as the CLI's sources and its compiled output name it. */
const USAGE_SOURCE = "apps/cli/src/cli-usage.ts";
const COMPILED_USAGE = "apps/cli/dist/cli-usage.js";

/**
 * Puts the finished usage text in place of the module that joins it, so showing it loads no command
 * (ADR-1102). The text comes from the CLI's compiled sources, which its build writes first; a build
 * without them fails.
 */
export async function cliUsageTextPlugin(repositoryRoot) {
  const { cliUsage } = await import(pathToFileURL(resolve(repositoryRoot, COMPILED_USAGE)).href);
  if (typeof cliUsage !== "string" || cliUsage.length === 0)
    throw new Error(`${COMPILED_USAGE} exports no usage text.`);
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
