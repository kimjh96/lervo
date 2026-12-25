import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { coordinateDataVersions } from "../../shared/schema-validator-contract.mjs";
import { repositoryRuntimeValidationPlugin } from "../lib/repository-runtime-validation.mjs";
import { terminalRuntimeValidationPlugin } from "../lib/terminal-runtime-validation.mjs";

const repository = resolve(import.meta.dirname, "../../..");
const { build } = createRequire(resolve(repository, "packages/schemas/package.json"))("esbuild");

it.each([
  ["shared", repositoryRuntimeValidationPlugin(repository)],
  // No member is given: a coordinate must be checked without loading any.
  ["terminal", terminalRuntimeValidationPlugin(repository, [])],
])(
  "bundles only canonical coordinate branches for owned parsing in the %s runtime and preserves JSON verdicts",
  async (_, plugin) => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-coordinate-bundle-"));
    try {
      const built = await build({
        absWorkingDir: repository,
        entryPoints: ["packages/schemas/dist/parse-event-writer-coordinate.js"],
        outfile: resolve(root, "parser.mjs"),
        bundle: true,
        format: "esm",
        platform: "node",
        target: "node22.13",
        metafile: true,
        plugins: [plugin],
        logLevel: "silent",
      });
      const inputs = Object.keys(built.metafile.inputs);
      expect(inputs.some((path) => path.endsWith("generated/coordinate-data-validators.js"))).toBe(
        true,
      );
      expect(inputs.some((path) => path.endsWith("generated/validators.js"))).toBe(false);
      expect(inputs.some((path) => path.endsWith("dist/coordinate-data-validation.js"))).toBe(
        false,
      );
      const program = `
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
const [root,repository,listed]=process.argv.slice(2);
const versions=JSON.parse(listed);
const {parseEventWriterCoordinateJson:parse}=await import(pathToFileURL(root+'/parser.mjs'));
const {validateSchema}=await import(pathToFileURL(repository+'/packages/schemas/dist/validate.js'));
let cases=0;
function compare(value){const text=JSON.stringify(value);assert.deepEqual(parse(text),validateSchema('eventWriterCoordinate',JSON.parse(text)).valid?value:null);cases++;}
function mutations(value){const variants=[null,true,false,0,1,7,1.5,'','bad',[],{}];if(value===null||typeof value!=='object')return variants;for(const key of Object.keys(value)){const missing=structuredClone(value);delete missing[key];variants.push(missing);for(const child of mutations(value[key])){const changed=structuredClone(value);changed[key]=child;variants.push(changed)}}return variants;}
const coordinate=v=>({schemaVersion:Math.max(1,v-1),projectId:'prj_coordinate',selectedEventSchemaVersion:v,activationEvidence:v===1?null:{activationId:'evact_'+'a'.repeat(24),observedAt:'2026-10-12T00:00:00Z',configurationHash:'sha256:'+'a'.repeat(64),readers:[{readerId:'reader_coordinate',readerKind:'local',peerIdentityHash:null,capabilities:{schemaVersion:1,capability:'event_reader',readableEventSchemaVersions:[1,2,3,4,5,6]}}]}});
for(const v of versions){const value=coordinate(v);assert.ok(validateSchema('eventWriterCoordinate',value).valid);compare(value);compare({...value,unexpected:true});for(const schemaVersion of versions)compare({...value,schemaVersion});}
for(const v of [...versions.slice(0,2),versions.at(-1)]){const value=coordinate(v);for(const changed of mutations(value))compare(changed);
}
assert.throws(()=>parse('{'),SyntaxError);
console.log(JSON.stringify({cases}));
`;
      const script = resolve(root, "compare.mjs");
      await writeFile(script, program);
      const result = JSON.parse(
        execFileSync(
          process.execPath,
          [
            "--disallow-code-generation-from-strings",
            script,
            root,
            repository,
            JSON.stringify(coordinateDataVersions),
          ],
          { encoding: "utf8" },
        ),
      );
      expect(result.cases).toBeGreaterThan(1000);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  30000,
);
