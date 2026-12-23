import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveCoordinateDataValidation } from "./repository-runtime-validation.mjs";
import { runtimeValidatorExtension, runtimeValidatorModule } from "./runtime-validator-loading.mjs";

const MEMBERS = "lervo-terminal-runtime-validator-members";

/**
 * The validator members the terminal runtime loads beside itself: the shared runtime's members
 * in `outputDirectory`, one per generated schema name, in name order.
 */
export async function terminalRuntimeValidatorMembers(repositoryRoot, outputDirectory) {
  const { default: names } = await import(
    pathToFileURL(resolve(repositoryRoot, "packages/schemas/dist/generated/validator-names.js"))
      .href
  );
  return Promise.all(
    names.map(async (name) => {
      const path = `${runtimeValidatorModule(name)}${runtimeValidatorExtension}`;
      const content = await readFile(resolve(outputDirectory, path));
      return { name, path, content };
    }),
  );
}

/**
 * Replaces the complete validator map in the terminal runtime with one that requires each
 * member on first use, bound to the members' hashes. Only the schemas package's validation
 * facade is redirected; nothing else may import the generated map. The coordinate's branches are
 * inside the runtime, so its own hash covers them.
 */
export function terminalRuntimeValidationPlugin(repositoryRoot, members) {
  const validator = resolve(repositoryRoot, "packages/schemas/dist/validate.js");
  const map = resolve(
    repositoryRoot,
    "scripts/distribution/lib/terminal-runtime-validator-map.mjs",
  );
  const hashes = Object.fromEntries(
    members.map(({ name, content }) => [
      name,
      `sha256:${createHash("sha256").update(content).digest("hex")}`,
    ]),
  );
  return {
    name: "terminal-runtime-validation-loading",
    setup(builder) {
      resolveCoordinateDataValidation(builder, repositoryRoot);
      builder.onResolve({ filter: /^#compiled-validators$/ }, (args) =>
        args.importer === validator ? { path: map } : undefined,
      );
      builder.onResolve({ filter: new RegExp(`^${MEMBERS}$`) }, (args) =>
        args.importer === map ? { path: MEMBERS, namespace: MEMBERS } : undefined,
      );
      builder.onLoad({ filter: /.*/, namespace: MEMBERS }, () => ({
        contents: JSON.stringify(hashes),
        loader: "json",
      }));
    },
  };
}
