import { createRequire } from "node:module";
import names from "../../../packages/schemas/dist/generated/validator-names.js";

/** Each schema's validator is a private CommonJS member beside the runtime entry. */
export const runtimeValidatorModule = (name) => `repository-runtime-validator-${name}`;
export const runtimeValidatorExtension = ".cjs";

/**
 * Loads a schema's validator from its own file on first use and keeps it. A name outside the
 * generated set reads as it would from a plain object, so lookups fail exactly as before.
 */
export function createRuntimeValidatorMap(validatorNames, load) {
  const known = new Set(validatorNames);
  const loaded = new Map();
  return new Proxy(Object.freeze({}), {
    get(target, name) {
      if (typeof name !== "string" || !known.has(name)) return target[name];
      let validator = loaded.get(name);
      if (validator === undefined) {
        validator = load(name)?.[name];
        if (typeof validator !== "function") throw new Error("schema_validator_artifact_invalid");
        loaded.set(name, validator);
      }
      return validator;
    },
  });
}

const require = createRequire(import.meta.url);
export default createRuntimeValidatorMap(
  names,
  (name) => require(`./${runtimeValidatorModule(name)}${runtimeValidatorExtension}`).default,
);
