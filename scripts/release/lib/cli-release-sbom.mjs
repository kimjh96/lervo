import { inOneOrder } from "../../../packages/name-order-contract/src/index.mjs";
import { repositoryRuntimeInventory } from "../../shared/repository-runtime-inventory.mjs";
import { repositoryRuntimeComponent } from "../../shared/repository-runtime-contract.mjs";
import { terminalHookComponents } from "./cli-terminal-hook-components.mjs";
import { cliNativeComponents } from "./cli-native-components.mjs";
import { createHash } from "node:crypto";

import { canonicalJson } from "../../shared/release-artifact-manifest.mjs";
import { createPnpmProductionGraph, pnpmPackageSha512 } from "./pnpm-production-graph.mjs";

const nativeSuffixes = [
  "darwin-arm64",
  "darwin-x64",
  "linux-arm64",
  "linux-arm64-musl",
  "linux-x64",
  "linux-x64-musl",
  "win32-arm64",
  "win32-x64",
];
const uuidUrlNamespace = Buffer.from("6ba7b8119dad11d180b400c04fd430c8", "hex");

export class ReleaseSbomError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ReleaseSbomError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new ReleaseSbomError(code, message);
}

function packageIdentity(coordinate) {
  const separator = coordinate.lastIndexOf("@");
  const fullName = coordinate.slice(0, separator);
  const version = coordinate.slice(separator + 1);
  if (!fullName || !version)
    fail("release_sbom_component_invalid", "The SBOM package coordinates are invalid.");
  if (fullName.startsWith("@")) {
    const [group, name, ...rest] = fullName.split("/");
    if (!group || !name || rest.length > 0) {
      fail("release_sbom_component_invalid", "The SBOM scoped-package coordinates are invalid.");
    }
    const purl = `pkg:npm/${encodeURIComponent(group)}/${encodeURIComponent(name)}@${encodeURIComponent(version)}`;
    return { fullName, group, name, purl, version };
  }
  const purl = `pkg:npm/${encodeURIComponent(fullName)}@${encodeURIComponent(version)}`;
  return { fullName, name: fullName, purl, version };
}

function componentFromCoordinate(coordinate, options = {}) {
  const identity = packageIdentity(coordinate);
  const component = {
    type: options.application ? "application" : "library",
    "bom-ref": identity.purl,
    ...(identity.group ? { group: identity.group } : {}),
    name: identity.name,
    version: identity.version,
    purl: identity.purl,
  };
  if (options.scope) component.scope = options.scope;
  if (options.sha512) {
    component.hashes = [{ alg: "SHA-512", content: options.sha512 }];
  }
  const properties = [];
  if (options.bundled) properties.push({ name: "lervo:release:bundled", value: "true" });
  if (options.locked) properties.push({ name: "lervo:release:locked", value: "true" });
  if (properties.length > 0) component.properties = properties;
  return component;
}

function nativeCoordinates(families) {
  if (families.length !== 1 || families[0].prefix !== "@anthropic-ai/claude-agent-sdk-") {
    fail("release_sbom_native_family_invalid", "The SBOM native dependency family is invalid.");
  }
  return nativeSuffixes
    .map((suffix) => `${families[0].prefix}${suffix}@${families[0].version}`)
    .sort();
}

function assertSourceConsistency(releaseManifest, graph, lockfile) {
  const required = graph.nodes
    .filter(({ optional }) => !optional)
    .map(({ coordinate }) => coordinate);
  if (canonicalJson(required) !== canonicalJson(releaseManifest.dependencies.portable)) {
    fail(
      "release_sbom_portable_closure_mismatch",
      "The SBOM production closure differs from the release manifest.",
    );
  }
  const optional = graph.nodes
    .filter(({ optional }) => optional)
    .map(({ coordinate }) => coordinate);
  if (
    canonicalJson(optional) !==
    canonicalJson(nativeCoordinates(releaseManifest.dependencies.platformSpecificFamilies))
  ) {
    fail(
      "release_sbom_optional_closure_mismatch",
      "The SBOM optional closure differs from the approved native family.",
    );
  }
  if (canonicalJson(graph.roots) !== canonicalJson(releaseManifest.directDependencies)) {
    fail(
      "release_sbom_roots_mismatch",
      "The SBOM direct dependencies differ from the release manifest.",
    );
  }
  const graphCoordinates = new Set(graph.nodes.map(({ coordinate }) => coordinate));
  for (const coordinate of releaseManifest.bundle.externalPackages) {
    if (!graphCoordinates.has(coordinate)) pnpmPackageSha512(lockfile, coordinate);
  }
}

function rootComponent(releaseManifest) {
  const coordinate = `${releaseManifest.artifact.name}@${releaseManifest.artifact.version}`;
  const component = componentFromCoordinate(coordinate, { application: true });
  const bundleFile = releaseManifest.archive.files.find(({ path }) => path === "dist/bin.js");
  if (!bundleFile)
    fail("release_sbom_bundle_hash_missing", "The SBOM bundle-hash source is missing.");
  return {
    ...component,
    hashes: [{ alg: "SHA-256", content: bundleFile.sha256.slice("sha256:".length) }],
    licenses: [{ license: { name: releaseManifest.artifact.license } }],
    properties: [
      { name: "lervo:release:artifact-digest", value: releaseManifest.artifactDigest },
      { name: "lervo:release:bundle-digest", value: releaseManifest.bundle.bundleDigest },
      {
        name: "lervo:release:portable-dependencies-digest",
        value: releaseManifest.dependencies.portableDigest,
      },
    ],
  };
}

export function releaseSbomSerialNumber(sbom) {
  const contentDigest = createHash("sha256").update(canonicalJson(sbom)).digest("hex");
  const bytes = createHash("sha1")
    .update(uuidUrlNamespace)
    .update(`urn:lervo:release-sbom:v1:${contentDigest}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return (
    `urn:uuid:${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-` +
    `${hex.slice(16, 20)}-${hex.slice(20)}`
  );
}

export function createCliReleaseSbom(releaseManifest, lockfile) {
  const graph = createPnpmProductionGraph(lockfile);
  assertSourceConsistency(releaseManifest, graph, lockfile);
  const native = [
    ...cliNativeComponents(releaseManifest),
    ...(releaseManifest.schemaVersion >= 8
      ? [
          repositoryRuntimeComponent(
            releaseManifest.schemaVersion >= 9
              ? repositoryRuntimeInventory(releaseManifest.archive.files).hash
              : releaseManifest.archive.files.find(
                  (entry) => entry.path === "dist/repository-runtime.js",
                )?.sha256,
            releaseManifest.schemaVersion >= 9 ? "inventory" : "single_file",
          ),
        ]
      : []),
  ];
  const bundled = new Set(releaseManifest.bundle.externalPackages);
  const graphCoordinates = new Set(graph.nodes.map(({ coordinate }) => coordinate));
  const bundledOnly = releaseManifest.bundle.externalPackages.filter(
    (coordinate) => !graphCoordinates.has(coordinate),
  );
  const components = [
    ...native,
    ...terminalHookComponents(releaseManifest),
    ...releaseManifest.bundle.workspacePackages.map((coordinate) =>
      componentFromCoordinate(coordinate, { bundled: true, scope: "required" }),
    ),
    ...graph.nodes.map((node) =>
      componentFromCoordinate(node.coordinate, {
        bundled: bundled.has(node.coordinate),
        locked: true,
        scope: node.optional ? "optional" : "required",
        sha512: node.sha512,
      }),
    ),
    ...bundledOnly.map((coordinate) =>
      componentFromCoordinate(coordinate, {
        bundled: true,
        locked: true,
        scope: "required",
        sha512: pnpmPackageSha512(lockfile, coordinate),
      }),
    ),
  ].sort((left, right) => inOneOrder(left["bom-ref"], right["bom-ref"]));
  const root = rootComponent(releaseManifest);
  const rootDependencies = [
    ...native.map((component) => component["bom-ref"]),
    ...terminalHookComponents(releaseManifest).map((component) => component["bom-ref"]),
    ...new Set(
      [
        ...graph.roots,
        ...releaseManifest.bundle.workspacePackages,
        ...releaseManifest.bundle.externalPackages,
      ].map((coordinate) => packageIdentity(coordinate).purl),
    ),
  ].sort();
  const dependencies = [
    ...[...native, ...terminalHookComponents(releaseManifest)].map((component) => ({
      ref: component["bom-ref"],
      dependsOn: [],
    })),
    { ref: root["bom-ref"], dependsOn: rootDependencies },
    ...graph.nodes.map((node) => ({
      ref: packageIdentity(node.coordinate).purl,
      dependsOn: node.dependencies.map((coordinate) => packageIdentity(coordinate).purl).sort(),
    })),
  ].sort((left, right) => inOneOrder(left.ref, right.ref));

  const sbom = {
    $schema: "https://cyclonedx.org/schema/bom-1.7.schema.json",
    bomFormat: "CycloneDX",
    specVersion: "1.7",
    version: 1,
    metadata: {
      lifecycles: [{ phase: "build" }],
      tools: {
        components: [
          {
            type: "application",
            name: "lervo-release-sbom",
            version:
              releaseManifest.schemaVersion >= 10
                ? "6"
                : releaseManifest.schemaVersion >= 9
                  ? "5"
                  : releaseManifest.schemaVersion === 8
                    ? "4"
                    : releaseManifest.schemaVersion === 7
                      ? "3"
                      : releaseManifest.schemaVersion === 6
                        ? "2"
                        : "1",
          },
        ],
      },
      component: root,
    },
    components,
    dependencies,
    properties: [
      {
        name: "lervo:release:inventory-source",
        value:
          releaseManifest.schemaVersion >= 6
            ? "pnpm-lock-esbuild-metafile-and-native-archive"
            : "pnpm-lock-and-esbuild-metafile",
      },
      { name: "lervo:release:workspace-relationships", value: "not-asserted" },
    ],
  };
  return {
    $schema: sbom.$schema,
    bomFormat: sbom.bomFormat,
    specVersion: sbom.specVersion,
    serialNumber: releaseSbomSerialNumber(sbom),
    version: sbom.version,
    metadata: sbom.metadata,
    components: sbom.components,
    dependencies: sbom.dependencies,
    properties: sbom.properties,
  };
}

export function releaseSbomDifferences(expected, actual) {
  const differences = [];
  for (const field of [
    "$schema",
    "bomFormat",
    "specVersion",
    "serialNumber",
    "version",
    "metadata",
    "components",
    "dependencies",
    "properties",
  ]) {
    if (canonicalJson(expected[field]) !== canonicalJson(actual?.[field])) differences.push(field);
  }
  return differences;
}

export function validateCliReleaseSbom(sbom, releaseManifest, lockfile) {
  if (sbom === null || typeof sbom !== "object" || Array.isArray(sbom)) {
    fail("release_sbom_invalid", "The CLI release SBOM structure is invalid.");
  }
  if (Object.hasOwn(sbom.metadata ?? {}, "timestamp")) {
    fail(
      "release_sbom_nondeterministic_metadata",
      "The CLI release SBOM contains nondeterministic metadata.",
    );
  }
  const expected = createCliReleaseSbom(releaseManifest, lockfile);
  const differences = releaseSbomDifferences(expected, sbom);
  if (differences.length > 0) {
    fail(
      "release_sbom_mismatch",
      `The CLI release SBOM differs from the approved source: ${differences.join(", ")}`,
    );
  }
  return sbom;
}
