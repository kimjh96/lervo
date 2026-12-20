import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { buildRepositoryRuntimeValidators } from "../lib/repository-runtime-validation.mjs";
import {
  terminalRuntimeValidationPlugin,
  terminalRuntimeValidatorMembers,
} from "../lib/terminal-runtime-validation.mjs";

const repository = resolve(import.meta.dirname, "../../..");
const { build } = createRequire(resolve(repository, "packages/schemas/package.json"))("esbuild");
const roots = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

it("loads each validator from its member on first use, only when its bytes hash to what the build bound", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-terminal-validation-"));
  roots.push(root);
  await buildRepositoryRuntimeValidators(build, repository, root);
  const members = await terminalRuntimeValidatorMembers(repository, root);
  const result = await build({
    absWorkingDir: repository,
    entryPoints: ["packages/schemas/dist/validate.js"],
    outfile: resolve(root, "runtime-v2.mjs"),
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22.13",
    metafile: true,
    plugins: [terminalRuntimeValidationPlugin(repository, members)],
    logLevel: "silent",
  });
  expect(
    Object.keys(result.metafile.inputs).filter((path) =>
      path.endsWith("packages/schemas/dist/generated/validators.js"),
    ),
  ).toEqual([]);
  // Each case runs before its schema's first use; a loaded validator stays loaded. The changed
  // member still exports a working validator, so only its hash refuses it.
  await writeFile(
    resolve(root, "repository-runtime-validator-adapter.cjs"),
    "exports.default={adapter:()=>true}",
  );
  await rm(resolve(root, "repository-runtime-validator-capabilityLock.cjs"));
  const code = `import{createRequire}from'node:module';import{pathToFileURL}from'node:url';import assert from'node:assert/strict';const[dir,repo]=process.argv.slice(1),req=createRequire(pathToFileURL(dir+'/runtime-v2.mjs')),loaded=()=>Object.keys(req.cache).filter(p=>p.includes('repository-runtime-validator-')).map(p=>p.slice(p.lastIndexOf('/')+1));const candidate=await import(pathToFileURL(dir+'/runtime-v2.mjs')),original=await import(pathToFileURL(repo+'/packages/schemas/dist/validate.js'));assert.deepEqual(loaded(),[]);for(const value of [null,{},{schemaVersion:1}])assert.deepEqual(candidate.validateSchema('event',value),original.validateSchema('event',value));assert.deepEqual(loaded(),['repository-runtime-validator-event.cjs']);const failure=(name)=>{try{candidate.validateSchema(name,{});return null}catch(error){return error.code??error.message}};console.log(JSON.stringify({changed:failure('adapter'),missing:failure('capabilityLock'),loaded:loaded()}));`;
  const outcome = JSON.parse(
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
  expect(outcome).toEqual({
    changed: "schema_validator_artifact_invalid",
    missing: "ENOENT",
    loaded: ["repository-runtime-validator-event.cjs"],
  });
}, 30000);
