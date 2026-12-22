import { createRequire } from "node:module";
import names from "../../../packages/schemas/dist/generated/validator-names.js";
import {
  createRuntimeValidatorMap,
  runtimeValidatorExtension,
  runtimeValidatorModule,
} from "./runtime-validator-loading.mjs";

const require = createRequire(import.meta.url);
export default createRuntimeValidatorMap(
  names,
  (name) => require(`./${runtimeValidatorModule(name)}${runtimeValidatorExtension}`).default,
);
