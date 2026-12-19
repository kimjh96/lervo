import { resolve } from "node:path";
import { verifySchemaValidatorArtifact } from "../../shared/schema-validator-artifact.mjs";
import { schemaValidatorModulePath } from "../../shared/schema-validator-contract.mjs";
import {
  runtimeValidatorExtension,
  runtimeValidatorModule,
} from "./repository-runtime-validator-map.mjs";

/** Only the shared application's validation import loads validators one schema at a time. */
export function repositoryRuntimeValidationPlugin(repositoryRoot) {
  const validator = resolve(repositoryRoot, "packages/schemas/dist/validate.js");
  const coordinateParser = resolve(
    repositoryRoot,
    "packages/schemas/dist/parse-event-writer-coordinate.js",
  );
  return {
    name: "repository-runtime-validation-loading",
    setup(builder) {
      builder.onResolve({ filter: /^#coordinate-data-validation$/ }, (args) => {
        if (args.importer !== coordinateParser) return;
        return {
          path: resolve(
            repositoryRoot,
            "scripts/distribution/lib/repository-runtime-coordinate-data.mjs",
          ),
        };
      });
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
    target: "node22.13",
    format: "cjs",
    legalComments: "none",
    logLevel: "silent",
    metafile: true,
  });
}
