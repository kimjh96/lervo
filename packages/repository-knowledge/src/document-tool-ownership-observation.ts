import { open, readFile } from "node:fs/promises";
import { posix, resolve } from "node:path";

import { loadDecisionTaxonomy, type RepositoryDocumentRole } from "@lervo/project";

import { authorHistory } from "./document-author-history.js";
import {
  declaredPackageManager,
  documentToolOwnership,
  hasGeneratedFileMarker,
  MARKER_BYTES,
  packageManagerWritesLockfile,
  RELEASE_PLEASE_CONFIGURATION_PATH,
  RELEASE_PLEASE_MANIFEST_PATH,
  releasePleaseChangelogPaths,
  type DocumentToolOwnershipEvidence,
} from "./document-tool-ownership.js";
import { heldTextFactsReader, type DocumentTextFactsReader } from "./document-text-facts.js";
import { optionalGitRead } from "./optional-git-read.js";
import { withProcessCostScope } from "./process-cost-observation.js";
import type { RepositorySource } from "./types.js";

const MAXIMUM_PATHS = 4096;
const CONFIGURATION_BYTES = 256 * 1024;

async function json(root: string, path: string): Promise<unknown> {
  try {
    const bytes = await readFile(resolve(root, path));
    if (bytes.byteLength > CONFIGURATION_BYTES) return null;
    return JSON.parse(bytes.toString("utf8")) as unknown;
  } catch {
    return null;
  }
}

/** Whether the file itself carries a marker; an unreadable file carries none. */
async function fileCarriesMarker(root: string, path: string): Promise<boolean> {
  let handle;
  try {
    handle = await open(resolve(root, path), "r");
    const buffer = Buffer.alloc(MARKER_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, MARKER_BYTES, 0);
    return hasGeneratedFileMarker(buffer.subarray(0, bytesRead).toString("utf8"));
  } catch {
    return false;
  } finally {
    await handle?.close();
  }
}

/**
 * ADR-0491: lockfiles among `paths` that the package manager declared by their own `package.json`,
 * or by the nearest ancestor `package.json` that declares one (a workspace root), writes.
 */
async function packageManagerOutputs(
  root: string,
  paths: readonly string[],
): Promise<Map<string, DocumentToolOwnershipEvidence>> {
  const outputs = new Map<string, DocumentToolOwnershipEvidence>();
  const manifests = new Map<string, unknown>();
  const manifest = async (directory: string) => {
    if (!manifests.has(directory))
      manifests.set(directory, await json(root, posix.join(directory, "package.json")));
    return manifests.get(directory);
  };
  for (const path of paths) {
    const directory = posix.dirname(path);
    if ((await manifest(directory)) === null) continue;
    for (let current = directory; ; current = posix.dirname(current)) {
      const manager = declaredPackageManager(await manifest(current));
      if (manager !== null) {
        if (packageManagerWritesLockfile(manager, posix.basename(path)))
          outputs.set(path, {
            kind: "generator_configuration",
            generator: "package_manager",
            packageManager: manager,
            configurationPath: posix.join(current, "package.json"),
          });
        break;
      }
      if (current === ".") break;
    }
  }
  return outputs;
}

async function generatorOutputs(
  root: string,
  paths: readonly string[],
): Promise<Map<string, DocumentToolOwnershipEvidence>> {
  const outputs = await packageManagerOutputs(root, paths);
  const configuration = await json(root, RELEASE_PLEASE_CONFIGURATION_PATH);
  if (configuration === null) return outputs;
  const manifest = await json(root, RELEASE_PLEASE_MANIFEST_PATH);
  for (const path of releasePleaseChangelogPaths({ configuration, manifest }))
    outputs.set(path, {
      kind: "generator_configuration",
      generator: "release_please",
      configurationPath: RELEASE_PLEASE_CONFIGURATION_PATH,
    });
  return outputs;
}

/** Paths whose `linguist-generated` attribute is set by the repository's `.gitattributes`. */
async function generatedAttributes(root: string, paths: readonly string[]): Promise<Set<string>> {
  const generated = new Set<string>();
  const output = await optionalGitRead(
    root,
    ["check-attr", "-z", "--stdin", "linguist-generated"],
    paths.map((path) => `${path}\0`).join(""),
  );
  if (output === null) return generated;
  const fields = output.split("\0");
  for (let index = 0; index + 2 < fields.length; index += 3)
    if (fields[index + 2] === "set" || fields[index + 2] === "true") generated.add(fields[index]!);
  return generated;
}

/**
 * ADR-0473: the paths among `paths` that a repository tool owns, each with the evidence that
 * proves it. Every probe is read-only and fails toward user ownership: an unreadable
 * configuration, a missing Git history, or an unreadable file contributes no evidence. A path in
 * `markers` is judged by that answer and its file is not opened again.
 */
export async function observeToolGeneratedDocuments(input: {
  repositoryRoot: string;
  paths: readonly string[];
  roles?: readonly RepositoryDocumentRole[];
  /** Whether the text already read of a path carries a generated-file marker. */
  markers?: ReadonlyMap<string, boolean>;
}): Promise<Map<string, DocumentToolOwnershipEvidence[]>> {
  const root = resolve(input.repositoryRoot);
  const paths = [...new Set(input.paths)].sort().slice(0, MAXIMUM_PATHS);
  const owned = new Map<string, DocumentToolOwnershipEvidence[]>();
  if (paths.length === 0) return owned;
  const roles =
    input.roles ??
    (await loadDecisionTaxonomy(root).then(
      (taxonomy) => taxonomy.documentPolicy.roles,
      () => [] as RepositoryDocumentRole[],
    ));
  const [outputs, attributes, history] = await withProcessCostScope("tool_ownership", () =>
    Promise.all([
      generatorOutputs(root, paths),
      generatedAttributes(root, paths),
      authorHistory(root, paths),
    ]),
  );
  for (const path of paths) {
    const evidence = documentToolOwnership({
      path,
      roles,
      generatorOutputs: outputs,
      generatedAttribute: attributes.has(path),
      generatedMarker: input.markers?.get(path) ?? (await fileCarriesMarker(root, path)),
      history: history.get(path) ?? [],
    });
    if (evidence.length > 0) owned.set(path, evidence);
  }
  return owned;
}

/** Whether each document carries a tool's marker, for those whose text tells. */
export function generatedMarkersOf(
  sources: readonly RepositorySource[],
  factsOf: DocumentTextFactsReader,
): Map<string, boolean> {
  return new Map(
    sources.flatMap((source): [string, boolean][] => {
      const marker = factsOf(source)?.generatedMarker ?? null;
      return marker === null ? [] : [[source.path, marker]];
    }),
  );
}

/**
 * The included Markdown sources of one scan that a repository tool owns. What was read from a
 * document's text answers for its file, except where that text does not tell.
 */
export async function toolGeneratedDocumentPaths(
  root: string,
  scan: { sources: readonly RepositorySource[] },
  taxonomy: { documentPolicy: { roles: readonly RepositoryDocumentRole[] } },
  factsOf: DocumentTextFactsReader = heldTextFactsReader(),
): Promise<Set<string>> {
  const documents = scan.sources.filter(
    (source) => source.status === "included" && /\.md$/iu.test(source.path),
  );
  return new Set(
    (
      await observeToolGeneratedDocuments({
        repositoryRoot: root,
        paths: documents.map((source) => source.path),
        roles: taxonomy.documentPolicy.roles,
        markers: generatedMarkersOf(documents, factsOf),
      })
    ).keys(),
  );
}
