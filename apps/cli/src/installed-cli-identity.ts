// ADR-0851: which installed release of the CLI is running. A verified release install writes its
// marker beside the package it installs (`host-cli-install.ts`), so the marker found above the
// running entry, naming this version's tag and a full commit, is the release and revision that run.
// A development build, a checkout's `dist`, or a marker naming another version is no installed run.
import { readFile, realpath } from "node:fs/promises";
import { dirname, resolve } from "node:path";

/** The file a verified release install writes into its install directory. */
export const INSTALL_MARKER = "lervo-host-install.json";
const FULL_COMMIT = /^[0-9a-f]{40}$/u;

/** The installed release a running CLI is: its version, its tag, and the revision it was built from. */
export interface InstalledCliIdentity {
  readonly version: string;
  readonly tag: string;
  readonly revision: string;
}

/** The installed release, or why the running CLI is not one. */
export type InstalledCliReading =
  | { readonly installed: true; readonly identity: InstalledCliIdentity }
  | { readonly installed: false; readonly reason: string };

/**
 * Reads the marker of the install that holds `entry`, the running CLI's own script, walking up from
 * its physical directory. The first marker found decides: it must name `v<version>` and a full
 * commit, so a marker left by another release never stands for this one.
 */
export async function installedCliIdentity(
  entry: string,
  version: string,
): Promise<InstalledCliReading> {
  let directory = dirname(await realpath(entry));
  for (;;) {
    const marker = resolve(directory, INSTALL_MARKER);
    const text = await readFile(marker, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
      throw error;
    });
    if (text !== null) return identityOf(marker, text, version);
    const parent = dirname(directory);
    if (parent === directory)
      return { installed: false, reason: `no ${INSTALL_MARKER} holds ${entry}` };
    directory = parent;
  }
}

function identityOf(marker: string, text: string, version: string): InstalledCliReading {
  let value: { tag?: unknown; commit?: unknown } | null;
  try {
    value = JSON.parse(text) as { tag?: unknown; commit?: unknown } | null;
  } catch {
    value = null;
  }
  const tag = `v${version}`;
  if (value?.tag !== tag || typeof value.commit !== "string" || !FULL_COMMIT.test(value.commit))
    return { installed: false, reason: `${marker} does not name ${tag} and a full commit` };
  return { installed: true, identity: { version, tag, revision: value.commit } };
}
