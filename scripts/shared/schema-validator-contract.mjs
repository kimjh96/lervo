export const coordinateDataVersions = Object.freeze([
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27,
  28, 29, 30, 31, 32, 33, 34, 35,
]);

/** Each schema's validator is its own generated module, named by its catalog key. */
export const schemaValidatorNameDirectory = "by-name";
export const schemaValidatorNamesFile = "validator-names.js";
export const schemaValidatorFileMaximumBytes = 16 * 1024 * 1024;
const schemaValidatorNamePattern = /^[a-z][A-Za-z0-9]{0,69}$/u;
export const schemaValidatorModulePath = (name) => `${schemaValidatorNameDirectory}/${name}.js`;
export const schemaValidatorNamesSource = (names) =>
  `export default Object.freeze(${JSON.stringify(names)});\n`;

/** Names become file names: ordered, portable and distinct even where case is not. */
export function validSchemaValidatorNames(names) {
  if (!Array.isArray(names) || names.length < 1) return false;
  const folded = new Set();
  let previous = "";
  for (const name of names) {
    if (typeof name !== "string" || !schemaValidatorNamePattern.test(name) || name <= previous)
      return false;
    if (folded.has(name.toLowerCase())) return false;
    folded.add(name.toLowerCase());
    previous = name;
  }
  return true;
}

export const schemaValidatorCompilerOptions = Object.freeze({
  allErrors: true,
  strict: true,
  inlineRefs: true,
  loopEnum: 3,
  loopRequired: 1,
  code: Object.freeze({ optimize: 2 }),
});

export function validSchemaValidatorManifest(manifest) {
  return (
    manifest !== null &&
    typeof manifest === "object" &&
    manifest.schemaVersion === 1 &&
    manifest.generatorVersion === 5 &&
    JSON.stringify(manifest.coordinateData?.versions) === JSON.stringify(coordinateDataVersions) &&
    /^sha256:[a-f0-9]{64}$/u.test(manifest.coordinateData?.contentHash ?? "") &&
    Number.isSafeInteger(manifest.coordinateData?.byteLength) &&
    manifest.coordinateData.byteLength > 0 &&
    manifest.coordinateData.byteLength <= schemaValidatorFileMaximumBytes &&
    Number.isSafeInteger(manifest.schemaCount) &&
    manifest.schemaCount >= 1 &&
    manifest.schemaCount <= 1024 &&
    validSchemaValidatorNames(manifest.byName?.names) &&
    manifest.byName.names.length === manifest.schemaCount &&
    /^sha256:[a-f0-9]{64}$/u.test(manifest.byName.contentHash ?? "") &&
    Number.isSafeInteger(manifest.byName.byteLength) &&
    manifest.byName.byteLength >= manifest.schemaCount &&
    manifest.byName.byteLength <= manifest.schemaCount * schemaValidatorFileMaximumBytes &&
    typeof manifest.toolchain?.ajv === "string" &&
    typeof manifest.toolchain?.esbuild === "string" &&
    Array.isArray(manifest.runtimeDependencies) &&
    manifest.runtimeDependencies.length <= 16 &&
    manifest.runtimeDependencies.every(
      (value) => typeof value === "string" && /^(?:@[^/]+\/)?[^/@]+@\d+\.\d+\.\d+$/.test(value),
    ) &&
    JSON.stringify(manifest.runtimeDependencies) ===
      JSON.stringify([...new Set(manifest.runtimeDependencies)].sort()) &&
    JSON.stringify(manifest.compilerOptions) === JSON.stringify(schemaValidatorCompilerOptions)
  );
}
