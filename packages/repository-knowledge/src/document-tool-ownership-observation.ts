import { open, readFile } from "node:fs/promises";
import { posix, resolve } from "node:path";

import { loadDecisionTaxonomy, type RepositoryDocumentRole } from "@lervo/project";

import { authorHistory } from "./document-author-history.js";
import {
  declaredPackageManager,
  documentToolOwnership,
  packageManagerWritesLockfile,
  RELEASE_PLEASE_CONFIGURATION_PATH,
  RELEASE_PLEASE_MANIFEST_PATH,
  releasePleaseChangelogPaths,
  type DocumentToolOwnershipEvidence,
} from "./document-tool-ownership.js";
import { optionalGitRead } from "./optional-git-read.js";
import { withProcessCostScope } from "./process-cost-observation.js";

const MAXIMUM_PATHS = 4096;
const LEADING_BYTES = 1024;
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

async function leadingContent(root: string, path: string): Promise<string | null> {
  let handle;
  try {
    handle = await open(resolve(root, path), "r");
    const buffer = Buffer.alloc(LEADING_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, LEADING_BYTES, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

/** The leading bytes of a text already read, cut and decoded the way `leadingContent` reads them. */
function leadingText(content: string): string {
  return Buffer.from(content.slice(0, LEADING_BYTES + 1))
    .subarray(0, LEADING_BYTES)
    .toString("utf8");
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
 * `contents` is judged by that text and its file is not opened again.
 */
export async function observeToolGeneratedDocuments(input: {
  repositoryRoot: string;
  paths: readonly string[];
  roles?: readonly RepositoryDocumentRole[];
  contents?: ReadonlyMap<string, string>;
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
    const known = input.contents?.get(path);
    const evidence = documentToolOwnership({
      path,
      roles,
      generatorOutputs: outputs,
      generatedAttribute: attributes.has(path),
      leadingContent: known === undefined ? await leadingContent(root, path) : leadingText(known),
      history: history.get(path) ?? [],
    });
    if (evidence.length > 0) owned.set(path, evidence);
  }
  return owned;
}

/**
 * The included Markdown sources of one scan that a repository tool owns. The text the scan holds
 * answers for the file, except where decoding dropped bytes, such as a byte order mark.
 */
export async function toolGeneratedDocumentPaths(
  root: string,
  scan: {
    sources: readonly { path: string; status: string; byteCount: number; content?: string }[];
  },
  taxonomy: { documentPolicy: { roles: readonly RepositoryDocumentRole[] } },
): Promise<Set<string>> {
  const documents = scan.sources.filter(
    (source) => source.status === "included" && /\.md$/iu.test(source.path),
  );
  const contents = new Map(
    documents.flatMap(({ path, byteCount, content }): [string, string][] =>
      content !== undefined && Buffer.byteLength(content) === byteCount ? [[path, content]] : [],
    ),
  );
  return new Set(
    (
      await observeToolGeneratedDocuments({
        repositoryRoot: root,
        paths: documents.map((source) => source.path),
        roles: taxonomy.documentPolicy.roles,
        contents,
      })
    ).keys(),
  );
}
