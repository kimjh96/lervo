import { resolve } from "node:path";
import { verifySchemaValidatorArtifact } from "../../shared/schema-validator-artifact.mjs";
import { schemaValidatorModulePath } from "../../shared/schema-validator-contract.mjs";
import { NODE_BUNDLE_TARGET } from "../../shared/node-bundle-target.mjs";
import { runtimeValidatorExtension, runtimeValidatorModule } from "./runtime-validator-loading.mjs";

/**
 * Validates an owned coordinate parse with its version's branch alone, in every runtime that is
 * built here (ADR-0503). Only the schemas package's coordinate parser is redirected.
 */
export function resolveCoordinateDataValidation(builder, repositoryRoot) {
  const coordinateParser = resolve(
    repositoryRoot,
    "packages/schemas/dist/parse-event-writer-coordinate.js",
  );
  const path = resolve(
    repositoryRoot,
    "scripts/distribution/lib/repository-runtime-coordinate-data.mjs",
  );
  builder.onResolve({ filter: /^#coordinate-data-validation$/ }, (args) =>
    args.importer === coordinateParser ? { path } : undefined,
  );
}

/** Only the shared application's validation import loads validators one schema at a time. */
export function repositoryRuntimeValidationPlugin(repositoryRoot) {
  const validator = resolve(repositoryRoot, "packages/schemas/dist/validate.js");
  return {
    name: "repository-runtime-validation-loading",
    setup(builder) {
      resolveCoordinateDataValidation(builder, repositoryRoot);
      builder.onResolve({ filter: /^#compiled-validators$/ }, (args) => {
        if (args.importer !== validator) return;
        return {
          path: resolve(
            repositoryRoot,
            "scripts/distribution/lib/repository-runtime-validator-map.mjs",
          ),
        };
      });
    },
  };
}

/** One CommonJS member per generated schema validator, named as the runtime map loads it. */
export async function buildRepositoryRuntimeValidators(build, repositoryRoot, outputDirectory) {
  const { byName } = await verifySchemaValidatorArtifact(repositoryRoot);
  return build({
    absWorkingDir: repositoryRoot,
    entryPoints: byName.names.map((name) => ({
      in: `packages/schemas/dist/generated/${schemaValidatorModulePath(name)}`,
      out: runtimeValidatorModule(name),
    })),
    outdir: outputDirectory,
    outExtension: { ".js": runtimeValidatorExtension },
    bundle: true,
    platform: "node",
    target: NODE_BUNDLE_TARGET,
    format: "cjs",
    legalComments: "none",
    logLevel: "silent",
    metafile: true,
  });
}
