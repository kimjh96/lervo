import { createHash } from "node:crypto";
import { open, readFile } from "node:fs/promises";

import { failNodeFleetApply } from "./node-fleet-apply-contract.js";

const sha256 = (value: string): string =>
  `sha256:${createHash("sha256").update(value).digest("hex")}`;

/** Writes a new owner-only file and fails if the path already exists. */
export async function writeExclusiveFile(path: string, bytes: string, mode: number): Promise<void> {
  const handle = await open(path, "wx", mode);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * Keeps a Node configuration's original bytes beside it as `<config><infix>-<12 hex>`, mode 0600.
 * The suffix starts the content digest, so one source hash has one backup; an identical existing
 * backup is reused and a different one fails with `node_config_backup_conflict`.
 */
export async function backUpNodeConfig(
  configPath: string,
  original: string,
  infix: string,
): Promise<string> {
  const backup = `${configPath}${infix}-${sha256(original).slice(7, 19)}`;
  try {
    await writeExclusiveFile(backup, original, 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if ((await readFile(backup, "utf8")) !== original)
      failNodeFleetApply(
        "node_config_backup_conflict",
        "A Node configuration backup with the same name holds different bytes.",
      );
  }
  return backup;
}
