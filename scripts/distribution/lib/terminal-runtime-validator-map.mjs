import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import memberHashes from "lervo-terminal-runtime-validator-members";
import {
  createRuntimeValidatorMap,
  runtimeValidatorExtension,
  runtimeValidatorModule,
} from "./runtime-validator-loading.mjs";

/**
 * The terminal hook runtime's validators. Each is a member beside the runtime file, required on
 * the first use of its schema and only when its bytes hash to what the build bound into the
 * runtime, as the launcher checks the runtime itself before importing it (ADR-0857).
 */
const require = createRequire(import.meta.url);
export default createRuntimeValidatorMap(Object.keys(memberHashes), (name) => {
  const path = fileURLToPath(
    new URL(`./${runtimeValidatorModule(name)}${runtimeValidatorExtension}`, import.meta.url),
  );
  const hash = `sha256:${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
  if (hash !== memberHashes[name]) throw new Error("schema_validator_artifact_invalid");
  return require(path).default;
});
