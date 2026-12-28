// The instruction bridge record: the registered profile it follows, its shape, and binding it to
// the entrypoint bytes a change leaves behind (ADR-0912). Every writer that changes a bridged
// entrypoint without changing the bridge itself rebinds the record here.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { parse, stringify } from "yaml";

import { listKnowledgeArtifactPaths } from "./artifact-paths.js";
import { sha256 } from "./integrity.js";
import type { KnowledgeFileOperation } from "./types.js";

export type InstructionBridgeProvider = "claude";

/** The provider whose entrypoint Lervo keeps bridged on its own, without a command that names one. */
export const MAINTAINED_INSTRUCTION_BRIDGE: InstructionBridgeProvider = "claude";

export interface InstructionBridgeProfile {
  profileId: "claude_agents_import_v1";
  profileVersion: 1;
  provider: "claude";
  canonicalPath: "AGENTS.md";
  targetPath: "CLAUDE.md";
  blockId: "provider_entry";
  discoveryContract: "claude-code-memory-import";
}

interface InstructionBridgeRecord {
  schemaVersion: 1;
  bridgeId: string;
  profile: { id: string; version: number; provider: string; discoveryContract: string };
  canonical: { path: string; contentHash: string };
  target: { path: string; contentHash: string; blockId: string; managedContentHash: string };
}

type InstructionBridgeRebinding = KnowledgeFileOperation & {
  action: "update";
  content: string;
  expectedCurrentHash: string;
  desiredHash: string;
};

export const INSTRUCTION_BRIDGE_DIRECTORY = ".lervo/knowledge/instruction-bridges";

const MAXIMUM_RECORDS = 256;
const HASH = /^sha256:[a-f0-9]{64}$/;

const profiles: Readonly<Record<InstructionBridgeProvider, InstructionBridgeProfile>> = {
  claude: {
    profileId: "claude_agents_import_v1",
    profileVersion: 1,
    provider: "claude",
    canonicalPath: "AGENTS.md",
    targetPath: "CLAUDE.md",
    blockId: "provider_entry",
    discoveryContract: "claude-code-memory-import",
  },
};

export function instructionBridgeProfile(
  provider: InstructionBridgeProvider,
): InstructionBridgeProfile {
  return profiles[provider];
}

/** The bytes of the record that binds a bridge to its canonical and target instructions. */
export function instructionBridgeRecordContent(input: {
  bridgeId: string;
  profile: InstructionBridgeProfile;
  canonicalHash: string;
  targetHash: string;
  managedContentHash: string;
}): string {
  const { bridgeId, profile } = input;
  const record: InstructionBridgeRecord = {
    schemaVersion: 1,
    bridgeId,
    profile: {
      id: profile.profileId,
      version: profile.profileVersion,
      provider: profile.provider,
      discoveryContract: profile.discoveryContract,
    },
    canonical: { path: profile.canonicalPath, contentHash: input.canonicalHash },
    target: {
      path: profile.targetPath,
      contentHash: input.targetHash,
      blockId: profile.blockId,
      managedContentHash: input.managedContentHash,
    },
  };
  return stringify(record, { lineWidth: 0, sortMapEntries: true });
}

const isHash = (value: unknown): boolean => typeof value === "string" && HASH.test(value);

/** The record `bytes` hold, or `null` when they do not satisfy a registered profile contract. */
export function parseInstructionBridgeRecord(bytes: Uint8Array): InstructionBridgeRecord | null {
  let value: Partial<InstructionBridgeRecord> | null;
  try {
    value = parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as typeof value;
  } catch {
    return null;
  }
  const profile = Object.values(profiles).find((item) => item.profileId === value?.profile?.id);
  return profile !== undefined &&
    value?.schemaVersion === 1 &&
    typeof value.bridgeId === "string" &&
    value.profile?.version === profile.profileVersion &&
    value.profile.provider === profile.provider &&
    value.profile.discoveryContract === profile.discoveryContract &&
    value.canonical?.path === profile.canonicalPath &&
    isHash(value.canonical.contentHash) &&
    value.target?.path === profile.targetPath &&
    value.target.blockId === profile.blockId &&
    isHash(value.target.contentHash) &&
    isHash(value.target.managedContentHash)
    ? (value as InstructionBridgeRecord)
    : null;
}

/** Whether `path` is an instruction bridge record. */
export function isInstructionBridgeRecordPath(path: string): boolean {
  return path.startsWith(`${INSTRUCTION_BRIDGE_DIRECTORY}/`);
}

/** The entrypoints a record binds, canonical first; none when it is not a valid record. */
export function instructionBridgeEntrypoints(bytes: Uint8Array): string[] {
  const record = parseInstructionBridgeRecord(bytes);
  return record === null ? [] : [record.canonical.path, record.target.path];
}

/**
 * The record bound to the entrypoint bytes a change leaves, or `null` when it already names them.
 * An invalid record or a missing entrypoint is also `null`: it stays as it is, and lint reports it.
 * The managed block's own hash is kept, so lint still refuses a changed block.
 */
export function rebindInstructionBridgeRecord(
  bytes: Uint8Array,
  contentHash: (path: string) => string | null,
): string | null {
  const record = parseInstructionBridgeRecord(bytes);
  if (record === null) return null;
  const canonical = contentHash(record.canonical.path);
  const target = contentHash(record.target.path);
  if (
    canonical === null ||
    target === null ||
    (canonical === record.canonical.contentHash && target === record.target.contentHash)
  )
    return null;
  return stringify(
    {
      ...record,
      canonical: { ...record.canonical, contentHash: canonical },
      target: { ...record.target, contentHash: target },
    },
    { lineWidth: 0, sortMapEntries: true },
  );
}

/** Every record that binds one of `entrypoints`; a change to none of them reads no record. */
async function recordsBinding(
  root: string,
  entrypoints: ReadonlySet<string>,
): Promise<{ path: string; bytes: Uint8Array }[]> {
  if (
    !Object.values(profiles).some(
      (profile) => entrypoints.has(profile.canonicalPath) || entrypoints.has(profile.targetPath),
    )
  )
    return [];
  const records: { path: string; bytes: Uint8Array }[] = [];
  for (const path of await listKnowledgeArtifactPaths({
    root,
    directory: INSTRUCTION_BRIDGE_DIRECTORY,
    extension: "yaml",
    maximumFiles: MAXIMUM_RECORDS,
  })) {
    const bytes = await readFile(resolve(root, path));
    if (instructionBridgeEntrypoints(bytes).some((entrypoint) => entrypoints.has(entrypoint)))
      records.push({ path, bytes });
  }
  return records;
}

/**
 * The records a change to `entrypoints` may rewrite, whether or not they are bound to the new bytes
 * already, so the scope a writer declares is the same before and after it writes.
 */
export async function instructionBridgeRecordPaths(
  root: string,
  entrypoints: readonly string[],
): Promise<string[]> {
  return (await recordsBinding(root, new Set(entrypoints))).map(({ path }) => path);
}

/**
 * The record updates that belong to a change writing `written` (content hash by path), so the
 * record and its entrypoint are applied, or rolled back, together. A change that writes no bridged
 * entrypoint reads no record.
 */
export async function planInstructionBridgeRebindings(
  root: string,
  written: ReadonlyMap<string, string>,
): Promise<InstructionBridgeRebinding[]> {
  const operations: InstructionBridgeRebinding[] = [];
  for (const { path, bytes } of await recordsBinding(root, new Set(written.keys()))) {
    const after = new Map<string, string | null>();
    for (const entrypoint of instructionBridgeEntrypoints(bytes))
      after.set(
        entrypoint,
        written.get(entrypoint) ?? (await currentHash(resolve(root, entrypoint))),
      );
    const content = rebindInstructionBridgeRecord(bytes, (name) => after.get(name) ?? null);
    if (content === null) continue;
    operations.push({
      path,
      action: "update",
      ownership: "lervo_generated",
      mediaType: "application/yaml",
      content,
      expectedCurrentHash: sha256(bytes),
      desiredHash: sha256(content),
    });
  }
  return operations;
}

async function currentHash(path: string): Promise<string | null> {
  try {
    return sha256(await readFile(path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}
