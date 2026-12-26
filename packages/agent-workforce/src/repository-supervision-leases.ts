import { lstatSync } from "node:fs";
import { resolve } from "node:path";
import { resolveRepositoryCoordinationHome } from "@lervo/project-storage";
import { createMissingSqliteFile } from "@lervo/sqlite-connection";
import { SQLiteSupervisionOwnerLeaseStore } from "./supervision-owner-lease.js";

const UNSAFE_FILE = "The repository supervision lease file is unsafe.";
const UNSAFE_SIDECAR = "A repository supervision lease sidecar is unsafe.";

/** Refuses a path that is not this user's own, only file; one that does not exist passes. */
function requireOwnFile(path: string, unsafe: string): void {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info === undefined) return;
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    (process.platform !== "win32" && ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()))
  )
    throw new Error(unsafe);
}

export async function openRepositorySupervisionLeases(
  root: string,
): Promise<SQLiteSupervisionOwnerLeaseStore> {
  const home = await resolveRepositoryCoordinationHome(root);
  const path = resolve(home.workforce, "supervision-leases.sqlite");
  createMissingSqliteFile(path);
  requireOwnFile(path, UNSAFE_FILE);
  for (const suffix of ["-wal", "-shm"]) requireOwnFile(`${path}${suffix}`, UNSAFE_SIDECAR);
  return SQLiteSupervisionOwnerLeaseStore.open(path);
}
