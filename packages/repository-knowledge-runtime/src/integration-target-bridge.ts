// The instruction bridge records on an integration ref (ADR-0912). Integration rebinds a record in
// the commit that writes its entrypoint, so a ref-only record needs no entry of its own in the
// disposition ledger: it is Lervo's exactly when rebinding the earlier record yields its bytes.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import {
  instructionBridgeEntrypoints,
  isInstructionBridgeRecordPath,
  rebindInstructionBridgeRecord,
  sha256,
} from "@lervo/repository-knowledge";

import { committedBlobHashes } from "./committed-blob-hashes.js";

const execute = promisify(execFile);
const MAXIMUM_RECORD_BYTES = 1024 * 1024;

/** A record the ref changed only by binding it to the entrypoints it changed. */
export interface ReboundBridgeRecord {
  /** The record as `base` holds it. */
  before: Uint8Array;
  /** The content hash of each entrypoint it binds, on the ref. */
  entrypoints: ReadonlyMap<string, string | null>;
}

/**
 * The records among `changed` (paths that differ from `base` to `target`) that are `base`'s record
 * rebound to `target`'s entrypoints. A record with any other change, or whose entrypoints did not
 * change, is left out, so an owner's own edit is never taken for Lervo's. The caller still judges
 * the entrypoints themselves.
 */
export async function reboundBridgeRecords(input: {
  repositoryRoot: string;
  base: string;
  target: string;
  changed: readonly string[];
}): Promise<Map<string, ReboundBridgeRecord>> {
  const { repositoryRoot: root, base, target } = input;
  const rebound = new Map<string, ReboundBridgeRecord>();
  const paths = input.changed.filter(isInstructionBridgeRecordPath);
  const [atBase, atTarget] = await Promise.all([
    committedBlobHashes(root, base, paths),
    committedBlobHashes(root, target, paths),
  ]);
  for (const path of paths) {
    if (!atBase.get(path) || !atTarget.get(path)) continue;
    const { stdout: before } = await execute(
      "git",
      ["-C", root, "cat-file", "blob", `${base}:${path}`],
      { encoding: "buffer", maxBuffer: MAXIMUM_RECORD_BYTES },
    );
    const names = instructionBridgeEntrypoints(before);
    if (!names.some((name) => input.changed.includes(name))) continue;
    const entrypoints = await committedBlobHashes(root, target, names);
    const content = rebindInstructionBridgeRecord(before, (name) => entrypoints.get(name) ?? null);
    if (content !== null && sha256(content) === atTarget.get(path))
      rebound.set(path, { before, entrypoints });
  }
  return rebound;
}

/**
 * The bytes each record needs once `returned` entrypoints are back at `base`: bound to them and to
 * the entrypoints that stay. A record none of whose entrypoints returned is not named.
 */
export async function bridgeRecordsAfterReturn(input: {
  repositoryRoot: string;
  base: string;
  records: ReadonlyMap<string, ReboundBridgeRecord>;
  returned: readonly string[];
}): Promise<Map<string, Uint8Array>> {
  const contents = new Map<string, Uint8Array>();
  for (const [path, { before, entrypoints }] of input.records) {
    const back = [...entrypoints.keys()].filter((name) => input.returned.includes(name));
    if (back.length === 0) continue;
    const after = new Map([
      ...entrypoints,
      ...(await committedBlobHashes(input.repositoryRoot, input.base, back)),
    ]);
    const content = rebindInstructionBridgeRecord(before, (name) => after.get(name) ?? null);
    contents.set(path, content === null ? before : new TextEncoder().encode(content));
  }
  return contents;
}
