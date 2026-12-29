import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { runtimeModuleManifest } from "@lervo/runtime-security";

/**
 * The bytes that name the build a module runs from (ADR-1102). An installed runtime is many files,
 * and its inventory beside them binds the bytes of each, so any changed file changes them. A bundle
 * or a workspace module without an inventory is its own file.
 */
export function runtimeBuildBytes(moduleUrl: string): Buffer {
  const inventory = new URL(`./${runtimeModuleManifest}`, moduleUrl);
  return readFileSync(fileURLToPath(existsSync(inventory) ? inventory : moduleUrl));
}
