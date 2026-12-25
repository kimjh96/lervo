import { Ajv2020, _ } from "ajv/dist/2020.js";
import standaloneCode from "ajv/dist/standalone/index.js";
import { build, version as esbuildVersion } from "esbuild";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  schemaValidatorCompilerOptions,
  validSchemaValidatorNames,
} from "../../../scripts/shared/schema-validator-contract.mjs";
import { installPrimitiveEnumIndex } from "./primitive-enum-keyword.mjs";
import { coordinateDataValidatorIds } from "./coordinate-data-validators.mjs";

/** Serves generated validator code to esbuild under one virtual module path per source. */
function generatedSourcePlugin(packageRoot, runtime, sources) {
  return {
    name: "schema-validation-runtime",
    setup(context) {
      context.onResolve({ filter: /^lervo-schema-runtime$/ }, () => ({
        path: "runtime",
        namespace: "schema-validation-runtime",
      }));
      context.onLoad({ filter: /.*/, namespace: "schema-validation-runtime" }, () => ({
        contents: runtime,
        loader: "js",
      }));
      context.onResolve({ filter: /^schema-validator:/ }, (args) => ({
        path: args.path.slice("schema-validator:".length),
        namespace: "schema-validator",
      }));
      context.onLoad({ filter: /.*/, namespace: "schema-validator" }, (args) => ({
        contents: sources[args.path],
        loader: "js",
        resolveDir: packageRoot,
      }));
    },
  };
}

/** Package identities of the node_modules inputs a generated bundle actually contains. */
async function runtimeDependencyInventory(packageRoot, metafile) {
  const dependencyRoots = [
    ...new Set(
      Object.keys(metafile.inputs).flatMap((path) => {
        const root = path
          .replaceAll("\\", "/")
          .match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1];
        return root ? [root] : [];
      }),
    ),
  ];
  return (
    await Promise.all(
      dependencyRoots.map(async (path) => {
        const manifest = JSON.parse(
          await readFile(resolve(packageRoot, path, "package.json"), "utf8"),
        );
        return `${manifest.name}@${manifest.version}`;
      }),
    )
  ).sort();
}

/** Build-only compiler. No runtime validation imports or initializes Ajv. */
export async function compileSchemaValidators(packageRoot) {
  const base = {
    absWorkingDir: packageRoot,
    bundle: true,
    write: false,
    platform: "node",
    target: "node22.13",
    logLevel: "silent",
    legalComments: "none",
  };
  const catalogBuild = await build({
    ...base,
    format: "esm",
    stdin: {
      contents:
        'export {schemaCatalog,schemaReferences} from "./src/schema-catalog.ts";' +
        'export {formats} from "./src/validation-format.ts";',
      resolveDir: packageRoot,
      loader: "ts",
    },
  });
  const { schemaCatalog, schemaReferences, formats } = await import(
    `data:text/javascript;base64,${Buffer.from(catalogBuild.outputFiles[0].contents).toString("base64")}`
  );
  const ajv = new Ajv2020({
    ...schemaValidatorCompilerOptions,
    code: {
      ...schemaValidatorCompilerOptions.code,
      source: true,
      formats: _`require("lervo-schema-runtime").formats`,
    },
  });
  installPrimitiveEnumIndex(ajv);
  for (const [name, format] of Object.entries(formats)) ajv.addFormat(name, format);
  for (const schema of schemaReferences) ajv.addSchema(schema);
  const ids = {};
  for (const [name, schema] of Object.entries(schemaCatalog)) {
    ajv.compile(schema);
    const id = schema.$id ?? `urn:lervo:standalone:${name}`;
    if (!schema.$id) ajv.addSchema(schema, id);
    ids[name] = id;
  }
  const runtimeBuild = await build({
    ...base,
    stdin: {
      contents:
        'export {formats} from "./src/validation-format.ts";' +
        'export {enumContains} from "./src/validation-enum.ts";',
      resolveDir: packageRoot,
      loader: "ts",
    },
    format: "cjs",
  });
  const names = Object.keys(ids).sort();
  if (!validSchemaValidatorNames(names)) throw new Error("schema_validator_name_invalid");
  const sources = {
    full: standaloneCode(ajv, ids),
    coordinateData: standaloneCode(
      ajv,
      coordinateDataValidatorIds(ajv, schemaCatalog.eventWriterCoordinate),
    ),
  };
  const byName = Object.fromEntries(
    names.map((name) => [name, standaloneCode(ajv, { [name]: ids[name] })]),
  );
  const plugin = generatedSourcePlugin(packageRoot, runtimeBuild.outputFiles[0].contents, {
    ...Object.fromEntries(Object.entries(byName).map(([name, code]) => [`name/${name}`, code])),
    ...Object.fromEntries(Object.entries(sources).map(([name, code]) => [`map/${name}`, code])),
  });
  const buildModules = async (entries) => {
    const output = await build({
      ...base,
      format: "esm",
      minify: true,
      metafile: true,
      outdir: "generated",
      entryPoints: entries.map(([out, path]) => ({ in: `schema-validator:${path}`, out })),
      plugins: [plugin],
    });
    const files = new Map(output.outputFiles.map((file) => [file.path, file.contents]));
    const bytes = entries.map(([out]) => files.get(resolve(packageRoot, "generated", `${out}.js`)));
    if (files.size !== entries.length || bytes.some((value) => !value))
      throw new Error("schema_validator_output_invalid");
    return { metafile: output.metafile, bytes: bytes.map((value) => Buffer.from(value)) };
  };
  const maps = await buildModules([
    ["validators", "map/full"],
    ["coordinate-data-validators", "map/coordinateData"],
  ]);
  const modules = await buildModules(names.map((name) => [name, `name/${name}`]));
  const require = createRequire(resolve(packageRoot, "package.json"));
  const runtimeDependencies = await runtimeDependencyInventory(packageRoot, maps.metafile);
  return {
    bytes: maps.bytes[0],
    coordinateDataBytes: maps.bytes[1],
    byName: names.map((name, index) => [name, modules.bytes[index]]),
    generatedSources: { full: sources.full, byName },
    schemaCount: Object.keys(schemaCatalog).length,
    runtimeDependencies,
    toolchain: { ajv: require("ajv/package.json").version, esbuild: esbuildVersion },
  };
}
