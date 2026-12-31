import { lstat, readdir } from "node:fs/promises";
import { basename, resolve } from "node:path";

import { inOneOrder } from "@lervo/name-order-contract";

import { isIgnorableFilesystemMetadata } from "./filesystem-metadata.js";
import { RepositoryKnowledgeError } from "./types.js";

const ARTIFACT_ID = /^[a-z][a-z0-9_-]*_([a-f0-9]{24,64})$/u;
const SHARD = /^[a-f0-9]{2}$/u;

export function knowledgeArtifactShard(id: string): string {
  const digest = ARTIFACT_ID.exec(id)?.[1];
  if (digest === undefined) {
    throw new RepositoryKnowledgeError(
      "knowledge_source_unsafe",
      "A knowledge artifact ID cannot be mapped to a deterministic shard.",
    );
  }
  return digest.slice(0, 2);
}

export function shardedKnowledgeArtifactPath(
  directory: string,
  id: string,
  extension: "json" | "yaml",
): string {
  return `${directory.replace(/\/$/u, "")}/${knowledgeArtifactShard(id)}/${id}.${extension}`;
}

/** Why one registry entry was held out of an inventory instead of listed. */
export type KnowledgeArtifactHoldReason =
  "a symbolic link" | "not a regular file" | "an unsupported entry" | "stored in the wrong shard";

/** One registry entry an inventory could not list safely, by its repository-relative path. */
export interface HeldKnowledgeArtifact {
  path: string;
  reason: KnowledgeArtifactHoldReason;
}

/**
 * Lists canonical two-hex shard paths and, during the v1 transition, legacy flat paths, holding
 * each entry that is no safe artifact file (a link, a special file, an unsupported name, or a file
 * in the wrong shard) by its own path. Callers validate the embedded ID and reject duplicates. An
 * unreadable or linked registry directory, or a count past the bound, still fails as a whole.
 * Once `signal` aborts, no further directory is read and the call rejects with the signal's
 * reason: a registry holds up to 256 shard directories, each one read in turn.
 */
export async function inventoryKnowledgeArtifactPaths(input: {
  root: string;
  directory: string;
  extension: "json" | "yaml";
  maximumFiles: number;
  signal?: AbortSignal | undefined;
}): Promise<{ paths: string[]; held: HeldKnowledgeArtifact[] }> {
  const absolute = resolve(input.root, input.directory);
  input.signal?.throwIfAborted();
  let entries;
  try {
    const stats = await lstat(absolute);
    if (!stats.isDirectory() || stats.isSymbolicLink())
      throw new Error("unsafe artifact directory");
    entries = await readdir(absolute, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { paths: [], held: [] };
    throw new RepositoryKnowledgeError(
      "knowledge_source_unsafe",
      "A knowledge artifact directory cannot be read safely.",
      undefined,
      { cause: error },
    );
  }
  const suffix = `.${input.extension}`;
  const files: string[] = [];
  const held: HeldKnowledgeArtifact[] = [];
  for (const entry of entries.sort((left, right) => inOneOrder(left.name, right.name))) {
    if (isIgnorableFilesystemMetadata(entry)) continue;
    const path = `${input.directory}/${entry.name}`;
    if (entry.isSymbolicLink()) {
      held.push({ path, reason: "a symbolic link" });
      continue;
    }
    if (entry.isFile() && entry.name.endsWith(suffix)) {
      files.push(path);
      continue;
    }
    if (!entry.isDirectory() || !SHARD.test(entry.name)) {
      held.push({
        path,
        reason:
          entry.isFile() || entry.isDirectory() ? "an unsupported entry" : "not a regular file",
      });
      continue;
    }
    input.signal?.throwIfAborted();
    const children = await readdir(resolve(absolute, entry.name), { withFileTypes: true });
    for (const child of children.sort((left, right) => inOneOrder(left.name, right.name))) {
      if (isIgnorableFilesystemMetadata(child)) continue;
      const childPath = `${path}/${child.name}`;
      if (child.isSymbolicLink()) held.push({ path: childPath, reason: "a symbolic link" });
      else if (!child.isFile()) held.push({ path: childPath, reason: "not a regular file" });
      else if (!child.name.endsWith(suffix))
        held.push({ path: childPath, reason: "an unsupported entry" });
      else {
        const digest = ARTIFACT_ID.exec(basename(child.name, suffix))?.[1];
        // A name that is no artifact ID is unsupported; only a valid ID can be misplaced.
        if (digest === undefined) held.push({ path: childPath, reason: "an unsupported entry" });
        else if (digest.slice(0, 2) !== entry.name)
          held.push({ path: childPath, reason: "stored in the wrong shard" });
        else files.push(childPath);
      }
    }
  }
  if (files.length + held.length > input.maximumFiles) {
    throw new RepositoryKnowledgeError(
      "knowledge_source_limit_exceeded",
      "The knowledge artifact count exceeds its bounded inventory limit.",
    );
  }
  return { paths: files.sort(), held };
}

const HELD_MESSAGES: Record<KnowledgeArtifactHoldReason, string> = {
  "a symbolic link": "A knowledge artifact directory contains a symbolic link.",
  "not a regular file": "A knowledge artifact registry contains an unsupported entry.",
  "an unsupported entry": "A knowledge artifact registry contains an unsupported entry.",
  "stored in the wrong shard": "A knowledge artifact is stored in the wrong shard.",
};

/**
 * The inventory for a reader that needs every entry: any held entry fails the whole listing.
 * Readers that can hold one entry and go on use `inventoryKnowledgeArtifactPaths`.
 */
export async function listKnowledgeArtifactPaths(input: {
  root: string;
  directory: string;
  extension: "json" | "yaml";
  maximumFiles: number;
}): Promise<string[]> {
  const { paths, held } = await inventoryKnowledgeArtifactPaths(input);
  const first = held[0];
  if (first !== undefined)
    throw new RepositoryKnowledgeError("knowledge_source_unsafe", HELD_MESSAGES[first.reason]);
  return paths;
}
