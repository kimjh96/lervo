import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import ts from "typescript";
import { compileSchemaValidators } from "../../../packages/schemas/scripts/compile-validators.mjs";
import { createRuntimeValidatorMap } from "../lib/repository-runtime-validator-map.mjs";
import { schemaValidatorModulePath } from "../../shared/schema-validator-contract.mjs";
import {
  buildRepositoryRuntimeValidators,
  repositoryRuntimeValidationPlugin,
} from "../lib/repository-runtime-validation.mjs";
const repository = resolve(import.meta.dirname, "../../..");
const { build } = createRequire(resolve(repository, "packages/schemas/package.json"))("esbuild");
const roots = [];
/** The schemas the catalog names; a schema added or removed changes it on purpose. */
const SCHEMA_COUNT = 233;
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

// Compiles the complete validator catalog; shared CI runners take about 50 s for 6 s of local work.
it("keeps every per-name generated function body exactly equal to the full canonical compiler", async () => {
  const compiled = await compileSchemaValidators(resolve(repository, "packages/schemas"));
  function functions(source) {
    const parsed = ts.createSourceFile(
        "validators.cjs",
        source,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.JS,
      ),
      result = new Map();
    function visit(node) {
      if (ts.isFunctionDeclaration(node) && node.name) {
        expect(result.has(node.name.text)).toBe(false);
        result.set(node.name.text, node.getText(parsed));
      }
      ts.forEachChild(node, visit);
    }
    visit(parsed);
    return result;
  }
  const full = functions(compiled.generatedSources.full);
  expect(full.size).toBe(SCHEMA_COUNT);
  expect(Object.keys(compiled.generatedSources.byName)).toHaveLength(SCHEMA_COUNT);
  for (const [schema, source] of Object.entries(compiled.generatedSources.byName))
    for (const [name, body] of functions(source))
      expect(body, `${schema} ${name}`).toBe(full.get(name));
  const generated = resolve(repository, "packages/schemas/dist/generated");
  // Buffer.equals: a deep matcher walks megabytes one byte at a time.
  expect(compiled.bytes.equals(await readFile(resolve(generated, "validators.js")))).toBe(true);
  for (const [name, bytes] of compiled.byName)
    expect(
      bytes.equals(await readFile(resolve(generated, schemaValidatorModulePath(name)))),
      name,
    ).toBe(true);
}, 180_000);

it("loads each validator from its own member once, on its first use", () => {
  const loads = [];
  const map = createRuntimeValidatorMap(["chosen", "other"], (name) => {
    loads.push(name);
    return { [name]: name === "chosen" ? () => false : () => true };
  });
  expect(loads).toEqual([]);
  expect(map.chosen(null)).toBe(false);
  expect(map.chosen(null)).toBe(false);
  expect(loads).toEqual(["chosen"]);
  expect(map.other(null)).toBe(true);
  expect(loads).toEqual(["chosen", "other"]);
  const broken = createRuntimeValidatorMap(["chosen"], () => ({ other: () => true }));
  expect(() => broken.chosen).toThrow("schema_validator_artifact_invalid");
});

it("preserves property-key coercion and original lookup failures", () => {
  for (const name of [
    null,
    undefined,
    1,
    Symbol("unknown"),
    "__proto__",
    "toString",
    "constructor",
    "absent",
  ]) {
    const full = { chosen: () => true },
      map = createRuntimeValidatorMap(["chosen"], () => full);
    function result(target) {
      try {
        return target[name](null);
      } catch (error) {
        return [error.name, error.message.replace("target[name]", "validator")];
      }
    }
    expect(result(map)).toEqual(result(full));
  }
  for (const throwing of [false, true]) {
    function call(lazy) {
      const trace = [],
        full = { chosen: () => true };
      const name = {
        [Symbol.toPrimitive](hint) {
          trace.push(hint);
          if (throwing) throw Error("key failed");
          return "chosen";
        },
      };
      const map = lazy ? createRuntimeValidatorMap(["chosen"], () => full) : full;
      try {
        return { result: map[name](null), trace };
      } catch (error) {
        return { error: error.message, trace };
      }
    }
    expect(call(true)).toEqual(call(false));
  }
});

it("runs the actual bundled validation facade with exact errors, per-name loading and no runtime code generation", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-runtime-validation-"));
  roots.push(root);
  await buildRepositoryRuntimeValidators(build, repository, root);
  await build({
    absWorkingDir: repository,
    entryPoints: ["packages/schemas/dist/validate.js"],
    outfile: resolve(root, "repository-runtime.js"),
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22.13",
    plugins: [repositoryRuntimeValidationPlugin(repository)],
    logLevel: "silent",
  });
  await writeFile(resolve(root, "package.json"), '{"type":"module"}');
  const code = `import{createRequire}from'node:module';import{readFileSync,readdirSync}from'node:fs';import{pathToFileURL}from'node:url';import assert from'node:assert/strict';const[dir,repo]=process.argv.slice(1),req=createRequire(pathToFileURL(dir+'/repository-runtime.js')),loaded=()=>Object.keys(req.cache).filter(p=>p.includes('repository-runtime-validator-')).map(p=>p.slice(p.lastIndexOf('/')+1)).sort();const candidate=await import(pathToFileURL(dir+'/repository-runtime.js'));assert.deepEqual(loaded(),[]);assert.equal(candidate.validateSchema('event',null).valid,false);assert.deepEqual(loaded(),['repository-runtime-validator-event.cjs']);const original=await import(pathToFileURL(repo+'/packages/schemas/dist/validate.js')),full=await import(pathToFileURL(repo+'/packages/schemas/dist/generated/validators.js'));let cases=0;function compare(name,value){assert.deepEqual(candidate.validateSchema(name,value),original.validateSchema(name,value));cases++;}for(const name of Object.keys(full.default))for(const value of [null,false,0,'',[],{},{schemaVersion:1}])compare(name,value);assert.equal(loaded().length,Object.keys(full.default).length);const fixtures=repo+'/packages/schemas/test/fixtures';for(const file of readdirSync(fixtures).filter(n=>/^(?:valid|invalid)(?:-|\\.)/.test(n)&&n.endsWith('.json')))for(const fixture of JSON.parse(readFileSync(fixtures+'/'+file,'utf8'))){compare(fixture.schema,fixture.value);if(fixture.value&&typeof fixture.value==='object'&&!Array.isArray(fixture.value))for(const key of Object.keys(fixture.value)){const missing={...fixture.value};delete missing[key];compare(fixture.schema,missing);compare(fixture.schema,{...fixture.value,[key]:null});}}const one=candidate.validateSchema('event',null);one.errors[0].message='caller changed';assert.deepEqual(candidate.validateSchema('event',null),original.validateSchema('event',null));console.log(JSON.stringify({cases,schemas:Object.keys(full.default).length}));`;
  const result = JSON.parse(
    execFileSync(
      process.execPath,
      [
        "--disallow-code-generation-from-strings",
        "--input-type=module",
        "--eval",
        code,
        root,
        repository,
      ],
      { encoding: "utf8" },
    ),
  );
  expect(result.schemas).toBe(SCHEMA_COUNT);
  expect(result.cases).toBeGreaterThan(2000);
}, 30000);
